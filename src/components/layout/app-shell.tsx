'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ArrowUp, ChevronsRight, Menu, Settings, X } from 'lucide-react'
import { Sidebar } from './sidebar'
import { MobileBottomNav } from './mobile-bottom-nav'
import { getRouteLabel, NavStateProvider } from './nav-state'
import { PurchasingLanguageSwitcher } from '@/components/purchasing-language-switcher'
import { MenuAccessProvider } from './menu-access-provider'
import { DbStorageWarningBanner } from './db-storage-warning-banner'
import type { SidebarMenuOrder } from './sidebar-menu-order'
import type { DatabaseStorageHealth } from '@/lib/db/storage-health'
import {
  canAccessPage,
  isMenuReadOnly,
  menuForPage,
  UNRESTRICTED_MENU_ACCESS,
  type MenuAccess,
} from '@/lib/auth/menu-permissions'

interface AppShellProps {
  children: React.ReactNode
  menuAccess?: MenuAccess
  initialMenuOrder?: SidebarMenuOrder | null
  dbStorageHealth?: DatabaseStorageHealth | null
}

const STORAGE_KEY = 'funtastic-sidebar-collapsed'
const SETTINGS_QUICK_PATHS = [
  '/settings/market-settings',
  '/settings/marketplaces',
  '/settings/company',
] as const

export function AppShell({
  children,
  menuAccess = UNRESTRICTED_MENU_ACCESS,
  initialMenuOrder,
  dbStorageHealth,
}: AppShellProps) {
  const pathname = usePathname() || '/dashboard'
  const is1688TrackingPopup = pathname === '/purchasing/orders/1688-tracking-run'
  const activeMenu = menuForPage(pathname)
  const readOnly = activeMenu && isMenuReadOnly(menuAccess, activeMenu)
  const canOpenSettings = SETTINGS_QUICK_PATHS.some((path) => canAccessPage(menuAccess, path))
  const mainRef = useRef<HTMLElement>(null)
  const [scrollExceededPath, setScrollExceededPath] = useState<string | null>(null)
  const showScrollTop = scrollExceededPath === pathname
  const [mobileMenuPath, setMobileMenuPath] = useState<string | null>(null)
  const mobileMenuOpen = mobileMenuPath === pathname
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem(STORAGE_KEY) === 'true'
    } catch {
      return false
    }
  })

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(STORAGE_KEY, String(next))
      } catch {
        // ignore
      }
      return next
    })
  }

  function toggleMobileMenu() {
    setMobileMenuPath((current) => (current === pathname ? null : pathname))
  }

  useEffect(() => {
    if (!mobileMenuOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileMenuPath(null)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [mobileMenuOpen])

  if (is1688TrackingPopup) {
    return (
      <MenuAccessProvider initialAccess={menuAccess}><NavStateProvider>
        <div data-app-translate className="h-dvh overflow-hidden bg-background">
          {children}
        </div>
      </NavStateProvider></MenuAccessProvider>
    )
  }

  return (
    <MenuAccessProvider initialAccess={menuAccess}><NavStateProvider>
      <div data-app-translate className="fixed inset-0 flex overflow-hidden">
        {collapsed ? (
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label="사이드바 펼치기"
            className="fixed left-2 top-2 z-50 hidden h-7 w-7 items-center justify-center rounded bg-gray-900 text-white shadow hover:bg-gray-800 lg:flex"
          >
            <ChevronsRight className="h-4 w-4" />
          </button>
        ) : (
          <div className="hidden h-full lg:flex">
            <Sidebar onCollapse={toggleCollapsed} initialMenuOrder={initialMenuOrder} />
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Mobile / Tablet Slim Sticky Top Header (< lg) */}
          <header
            data-testid="mobile-top-header"
            className="sticky top-0 z-40 grid h-[calc(3rem+env(safe-area-inset-top))] shrink-0 grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-center border-b border-slate-200 bg-white/95 px-1.5 pt-[env(safe-area-inset-top)] backdrop-blur lg:hidden"
          >
            <button
              type="button"
              onClick={toggleMobileMenu}
              aria-label="메뉴 열기"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-navigation"
              className="flex h-11 w-11 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 active:bg-slate-200"
            >
              <Menu className="h-5 w-5" />
            </button>
            <p className="truncate px-2 text-center text-sm font-bold tracking-tight text-slate-900">
              {getRouteLabel(pathname)}
            </p>
            {canOpenSettings ? (
              <Link
                href="/settings"
                aria-label="설정"
                title="설정"
                className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                  pathname.startsWith('/settings')
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200'
                }`}
              >
                <Settings className="h-4 w-4" />
              </Link>
            ) : (
              <span aria-hidden="true" className="h-11 w-11" />
            )}
          </header>

          <main
            ref={mainRef}
            onScroll={(event) => {
              const exceeded = event.currentTarget.scrollTop > 300
              setScrollExceededPath((current) => {
                const next = exceeded ? pathname : null
                return current === next ? current : next
              })
            }}
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-gray-50 p-3 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:p-4 sm:pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:p-6 lg:pb-10"
          >
            <PurchasingLanguageSwitcher />
            <DbStorageWarningBanner health={dbStorageHealth} />
            {readOnly && <p role="status" className="mb-3 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">읽기 전용 · 이 메뉴의 변경 사항은 저장할 수 없습니다.</p>}
            {children}
          </main>

          {/* Mobile Fixed 5-Tab Bottom App Bar (< lg) */}
          <MobileBottomNav
            menuAccess={menuAccess}
            drawerOpen={mobileMenuOpen}
            onToggleDrawer={toggleMobileMenu}
          />

          {showScrollTop ? (
            <button
              type="button"
              onClick={() => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
              aria-label="맨 위로 이동"
              title="맨 위로"
              className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] right-4 z-40 inline-flex h-11 w-11 items-center justify-center rounded-full bg-gray-900 text-sm font-semibold text-white shadow-lg transition hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2 lg:bottom-6 lg:right-6 lg:w-auto lg:gap-1.5 lg:px-4"
            >
              <ArrowUp className="h-4 w-4" />
              <span className="hidden lg:inline">맨 위로</span>
            </button>
          ) : null}
        </div>
        {mobileMenuOpen ? (
          <div className="fixed inset-0 z-[60] lg:hidden" role="dialog" aria-modal="true" aria-label="주 메뉴">
            <button
              type="button"
              onClick={() => setMobileMenuPath(null)}
              aria-label="메뉴 닫기"
              className="absolute inset-0 bg-black/45 transition-opacity"
            />
            <div
              id="mobile-navigation"
              className="relative h-full w-[min(18rem,84vw)] shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <Sidebar mobile onNavigate={() => setMobileMenuPath(null)} initialMenuOrder={initialMenuOrder} />
              <button
                type="button"
                onClick={() => setMobileMenuPath(null)}
                aria-label="메뉴 닫기"
                className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </NavStateProvider></MenuAccessProvider>
  )
}
