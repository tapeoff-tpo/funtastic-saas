'use client'

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { useMenuAccess } from './menu-access-provider'
import { canAccessPage } from '@/lib/auth/menu-permissions'

const TABS_KEY = 'funtastic-tabs'
const FAVS_KEY = 'funtastic-favorites'
const MAX_TABS = 12

export interface OpenTab {
  href: string
  label: string
}

function stripQuery(href: string): string {
  const i = href.indexOf('?')
  return i === -1 ? href : href.slice(0, i)
}

export function tabPathname(tab: { href: string }): string {
  return stripQuery(tab.href)
}

const ROUTE_LABELS: Record<string, string> = {
  '/operations/coupang-registration': '쿠팡상품등록',
  '/access-denied': '접근 권한 안내',
  '/admin/accounts': '계정관리',
  '/dashboard': '대시보드',
  '/orders': '주문 관리',
  '/orders/collect': '주문 수집',
  '/orders/import': '주문 가져오기',
  '/orders/claims': '클레임 관리',
  '/costs': '품목·원가',
  '/purchasing/china-inventory': '중국재고',
  '/purchasing/saas-china-inventory': '중국재고(SaaS)',
  '/purchasing/china-shipments': '중국출고',
  '/purchasing/import-documents': '무역서류',
  '/purchasing/quarantine': '검역·인증 관리',
  '/purchasing/shipment-costs': '원가계산',
  '/purchasing/shipment-cost-analysis': '원가분석',
  '/purchasing/inbound-board': '게시판',
  '/purchasing/orders': '발주',
  '/purchasing/payment-flow': '발주금액',
  '/purchasing/deposits': '입금·세금계산서',
  '/purchasing/purchases': '발주검토',
  '/purchasing/raw-data': '발주 로우데이터',
  '/purchasing/overdue': '구매/입고지연',
  '/purchasing/quotes': '견적서',
  '/cs': '반품/상품 검수',
  '/cs/inquiries': '문의',
  '/cs/office-recall': '회수송장 스캔·폐기',
  '/shipping': '출고 작업',
  '/shipping/held': '미발송 관리',
  '/shipping/scan': '바코드 스캔',
  '/shipping/invoice': '송장 업로드',
  '/shipping/combined': '합포장 관리',
  '/shipping/templates': '택배 양식 관리',
  '/shipping/print': '배송 라벨 인쇄',
  '/products': '상품 관리',
  '/products/new': '상품 등록',
  '/products/mapping': '매핑관리',
  '/products/mapping-codes': '매핑코드 마스터',
  '/products/categories': '카테고리',
  '/products/marketplace-categories': '마켓 카테고리 매핑',
  '/inventory': '재고관리',
  '/inventory/adjustments': '입출고관리',
  '/inventory/dead-stock': '악성재고',
  '/analytics': '상품 · 재고 판매분석',
  '/analytics/dead-stock': '악성재고',
  '/analytics/sales-report': '매출 · 손익 보고',
  '/marketing/calendar': '마케팅 캘린더',
  '/analytics/price-table': '판매가 테이블',
  '/analytics/sabangnet-review': '사방넷 검수',
  '/outbound-reflection': '출고반영',
  '/analytics/rocket-outbound': '로켓배송/대량 매출',
  '/analytics/short-meeting': '숏미팅',
  '/new-products': '상품관리',
  '/operations/deal-calendar': '딜 캘린더',
  '/operations/sourcing': '소싱',
  '/operations/product-operations': '상품 운영',
  '/operations/marketplace-registration': '상품등록',
  '/operations/detail-pages': '상세페이지 제작',
  '/operations/ai-accounts': 'AI 계정공유',
  '/operations/clients': '거래처 정보',
  '/settings': '설정',
  '/settings/account': '계정 설정',
  '/settings/company': '회사 설정',
  '/settings/marketplaces': '마켓연동',
  '/settings/market-settings': '마켓설정',
  '/settings/menu': '메뉴 설정',
}

export function getRouteLabel(pathname: string): string {
  if (ROUTE_LABELS[pathname]) return ROUTE_LABELS[pathname]
  if (/^\/orders\/[^/]+$/.test(pathname)) return '주문 상세'
  if (/^\/products\/[^/]+$/.test(pathname)) return '상품 상세'
  const seg = pathname.split('/').filter(Boolean).pop()
  return seg ?? pathname
}

interface NavStateValue {
  tabs: OpenTab[]
  favorites: string[]
  closeTab: (href: string) => void
  closeOthers: (href: string) => void
  closeAll: () => void
  toggleFavorite: (href: string) => void
  isFavorite: (href: string) => boolean
}

const NavStateContext = createContext<NavStateValue | null>(null)

export function NavStateProvider({ children }: { children: React.ReactNode }) {
  const access = useMenuAccess()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const search = searchParams?.toString() ?? ''
  const fullHref = pathname ? (search ? `${pathname}?${search}` : pathname) : ''
  const [tabs, setTabs] = useState<OpenTab[]>([])
  const [favorites, setFavorites] = useState<string[]>([])
  const [hydrated, setHydrated] = useState(false)
  const [lastTrackedFullHref, setLastTrackedFullHref] = useState<string>(fullHref)

  const upsertTab = (prev: OpenTab[], currentPath: string, currentFullHref: string): OpenTab[] => {
    if (!currentPath || currentPath === '/dashboard') return prev
    const idx = prev.findIndex((tab) => stripQuery(tab.href) === currentPath)
    const label = getRouteLabel(currentPath)
    if (idx >= 0) {
      if (prev[idx].href === currentFullHref && prev[idx].label === label) return prev
      const updated = prev.slice()
      updated[idx] = { ...prev[idx], href: currentFullHref, label }
      return updated
    }
    const next: OpenTab = { href: currentFullHref, label }
    const updated = [...prev, next]
    return updated.length > MAX_TABS ? updated.slice(-MAX_TABS) : updated
  }

  if (hydrated && lastTrackedFullHref !== fullHref) {
    setLastTrackedFullHref(fullHref)
    if (pathname && pathname !== '/dashboard') {
      setTabs((prev) => upsertTab(prev, pathname, fullHref))
    }
  }

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      let loadedTabs: OpenTab[] = []
      let loadedFavs: string[] = []
      try {
        const t = localStorage.getItem(TABS_KEY)
        if (t) {
          const saved: unknown = JSON.parse(t)
          if (Array.isArray(saved)) {
            loadedTabs = saved
              .filter((tab): tab is OpenTab => Boolean(tab && typeof tab.href === 'string'))
              .map((tab) => ({ ...tab, label: getRouteLabel(stripQuery(tab.href)) }))
          }
        }
        const f = localStorage.getItem(FAVS_KEY)
        if (f) {
          const parsedFavs: unknown = JSON.parse(f)
          if (Array.isArray(parsedFavs)) {
            loadedFavs = parsedFavs.filter((item): item is string => typeof item === 'string')
          }
        }
      } catch {
        // ignore
      }
      setTabs(pathname ? upsertTab(loadedTabs, pathname, fullHref) : loadedTabs)
      setFavorites(loadedFavs)
      setLastTrackedFullHref(fullHref)
      setHydrated(true)
    })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!hydrated) return
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(tabs))
    } catch {
      // ignore
    }
  }, [tabs, hydrated])

  useEffect(() => {
    if (!hydrated) return
    try {
      localStorage.setItem(FAVS_KEY, JSON.stringify(favorites))
    } catch {
      // ignore
    }
  }, [favorites, hydrated])

  const closeTab = useCallback((href: string) => {
    const path = stripQuery(href)
    setTabs((prev) => prev.filter((tab) => stripQuery(tab.href) !== path))
  }, [])

  const closeOthers = useCallback((href: string) => {
    const path = stripQuery(href)
    setTabs((prev) => prev.filter((tab) => stripQuery(tab.href) === path))
  }, [])

  const closeAll = useCallback(() => {
    setTabs([])
  }, [])

  const toggleFavorite = useCallback((href: string) => {
    setFavorites((prev) =>
      prev.includes(href) ? prev.filter((item) => item !== href) : [...prev, href],
    )
  }, [])

  const isFavorite = useCallback(
    (href: string) => favorites.includes(href),
    [favorites],
  )

  return (
    <NavStateContext.Provider
      value={{ tabs: tabs.filter((tab) => canAccessPage(access, tab.href)), favorites: favorites.filter((href) => canAccessPage(access, href)), closeTab, closeOthers, closeAll, toggleFavorite, isFavorite }}
    >
      {children}
    </NavStateContext.Provider>
  )
}

export function useNavState() {
  const ctx = useContext(NavStateContext)
  if (!ctx) throw new Error('useNavState must be used inside NavStateProvider')
  return ctx
}
