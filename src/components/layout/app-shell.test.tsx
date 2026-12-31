import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { AppShell } from './app-shell'

vi.mock('next/navigation', () => ({
  usePathname: () => '/analytics/sales-report',
  useRouter: () => ({ refresh: vi.fn() }),
}))

vi.mock('./sidebar', () => ({
  Sidebar: ({ mobile }: { mobile?: boolean }) => (
    <aside data-testid={mobile ? 'mobile-sidebar' : 'sidebar'}>사이드바</aside>
  ),
}))

vi.mock('./nav-state', () => ({
  getRouteLabel: (path: string) => (path === '/analytics/sales-report' ? '매출 · 손익 보고' : '대시보드'),
  NavStateProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

vi.mock('@/components/purchasing-language-switcher', () => ({
  PurchasingLanguageSwitcher: () => <div data-testid="language-switcher">언어 전환</div>,
}))

describe('AppShell hybrid desktop + mobile layout', () => {
  it('renders desktop sidebar + mobile top header + mobile bottom 5-tab nav without a top open-tabs bar, and toggles mobile drawer', () => {
    render(<AppShell><p>페이지 내용</p></AppShell>)

    const boundary = document.querySelector('[data-app-translate]')
    expect(boundary).toBeInTheDocument()
    expect(boundary).toContainElement(screen.getByTestId('sidebar'))
    expect(boundary).toContainElement(screen.getByTestId('language-switcher'))
    expect(boundary).toContainElement(screen.getByText('페이지 내용'))
    expect(screen.queryByRole('region', { name: '열린 메뉴 탭 바' })).not.toBeInTheDocument()

    // Mobile sticky top header shows current Korean page title, hamburger trigger, and settings link
    const topHeader = screen.getByTestId('mobile-top-header')
    expect(within(topHeader).getByText('매출 · 손익 보고')).toBeInTheDocument()
    expect(within(topHeader).getByRole('button', { name: '메뉴 열기' })).toBeInTheDocument()
    expect(within(topHeader).getByRole('link', { name: '설정' })).toHaveAttribute('href', '/settings')

    // Mobile fixed bottom 5-tab bar has all 5 thumb-friendly tabs
    const bottomNav = screen.getByTestId('mobile-bottom-nav')
    expect(within(bottomNav).getByRole('link', { name: '매출·손익' })).toHaveAttribute('href', '/analytics/sales-report')
    expect(within(bottomNav).getByRole('link', { name: '매출·손익' })).toHaveAttribute('aria-current', 'page')
    expect(within(bottomNav).getByRole('link', { name: '문의 승인' })).toHaveAttribute('href', '/cs/inquiries')
    expect(within(bottomNav).getByRole('link', { name: '스캔·검수' })).toHaveAttribute('href', '/shipping/office-recall')
    expect(within(bottomNav).getByRole('link', { name: '클레임' })).toHaveAttribute('href', '/orders/claims')

    // Opening mobile drawer via bottom 전체메뉴 button renders overlay dialog with mobile sidebar
    expect(screen.queryByRole('dialog', { name: '주 메뉴' })).not.toBeInTheDocument()
    fireEvent.click(within(bottomNav).getByRole('button', { name: '전체메뉴' }))
    expect(screen.getByRole('dialog', { name: '주 메뉴' })).toBeInTheDocument()
    expect(screen.getByTestId('mobile-sidebar')).toBeInTheDocument()

    // Closing via Escape closes the drawer cleanly
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '주 메뉴' })).not.toBeInTheDocument()
  })
})
