'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BarChart3, ClipboardList, Menu, MessageSquareText, ScanBarcode } from 'lucide-react'
import { canAccessPage, type MenuAccess } from '@/lib/auth/menu-permissions'

interface MobileBottomNavProps {
  menuAccess: MenuAccess
  drawerOpen: boolean
  onToggleDrawer: () => void
}

const MOBILE_TABS = [
  {
    id: 'sales',
    href: '/analytics/sales-report',
    label: '매출·손익',
    icon: BarChart3,
    isActive: (pathname: string) => pathname.startsWith('/analytics'),
  },
  {
    id: 'inquiries',
    href: '/cs/inquiries',
    label: '문의 승인',
    icon: MessageSquareText,
    isActive: (pathname: string) => pathname.startsWith('/cs/inquiries'),
  },
  {
    id: 'scan',
    href: '/shipping/office-recall',
    label: '스캔·검수',
    icon: ScanBarcode,
    isActive: (pathname: string) =>
      pathname === '/cs' || pathname.startsWith('/shipping') || pathname.startsWith('/cs/office-recall'),
  },
  {
    id: 'claims',
    href: '/orders/claims',
    label: '클레임',
    icon: ClipboardList,
    isActive: (pathname: string) => pathname.startsWith('/orders/claims'),
  },
] as const

export function MobileBottomNav({
  menuAccess,
  drawerOpen,
  onToggleDrawer,
}: MobileBottomNavProps) {
  const pathname = usePathname() || '/dashboard'
  const visibleTabs = MOBILE_TABS.filter((tab) => canAccessPage(menuAccess, tab.href))

  return (
    <nav
      aria-label="모바일 하단 빠른 메뉴"
      data-testid="mobile-bottom-nav"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_10px_rgba(15,23,42,0.06)] backdrop-blur lg:hidden"
    >
      <div
        className="grid items-stretch"
        style={{ gridTemplateColumns: `repeat(${visibleTabs.length + 1}, minmax(0, 1fr))` }}
      >
        {visibleTabs.map((tab) => {
          const Icon = tab.icon
          const active = !drawerOpen && tab.isActive(pathname)
          return (
            <Link
              key={tab.id}
              href={tab.href}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-[54px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-semibold transition-colors ${
                active
                  ? 'text-indigo-700'
                  : 'text-slate-500 active:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span
                className={`flex h-6 w-10 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-indigo-100 text-indigo-700' : ''
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
              </span>
              <span className="truncate leading-tight">{tab.label}</span>
            </Link>
          )
        })}

        <button
          type="button"
          onClick={onToggleDrawer}
          aria-expanded={drawerOpen}
          aria-controls="mobile-navigation"
          aria-label="전체메뉴"
          className={`flex min-h-[54px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-semibold transition-colors ${
            drawerOpen
              ? 'text-indigo-700'
              : 'text-slate-500 active:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <span
            className={`flex h-6 w-10 items-center justify-center rounded-full transition-colors ${
              drawerOpen ? 'bg-indigo-100 text-indigo-700' : ''
            }`}
          >
            <Menu className="h-4 w-4 shrink-0" />
          </span>
          <span className="truncate leading-tight">전체메뉴</span>
        </button>
      </div>
    </nav>
  )
}
