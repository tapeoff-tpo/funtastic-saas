'use client'

import Link from 'next/link'
import { BarChart3, FileSpreadsheet, Sparkles } from 'lucide-react'

export type AnalyticsHubSection = 'sales-report' | 'intelligence' | 'price-table'

const HUB_TABS: Array<{
  key: AnalyticsHubSection
  href: string
  badge: string
  title: string
  subtitle: string
  icon: typeof BarChart3
}> = [
  {
    key: 'sales-report',
    href: '/analytics/sales-report',
    badge: '①',
    title: '매출 · 손익 보고',
    subtitle: '월별·연간·사업자·채널·배송비',
    icon: BarChart3,
  },
  {
    key: 'intelligence',
    href: '/analytics',
    badge: '②',
    title: '상품 · 재고 판매분석',
    subtitle: '베스트×채널 · 신상품 · 악성재고',
    icon: Sparkles,
  },
  {
    key: 'price-table',
    href: '/analytics/price-table',
    badge: '③',
    title: '판매가 테이블',
    subtitle: '채널별 판매가·마진 관리',
    icon: FileSpreadsheet,
  },
]

export function AnalyticsHubNav({ active }: { active: AnalyticsHubSection }) {
  return (
    <nav
      aria-label="매출 · 상품 분석 통합 스위처"
      className="grid gap-2 rounded-xl border bg-card p-1.5 shadow-xs sm:grid-cols-3"
    >
      {HUB_TABS.map((tab) => {
        const Icon = tab.icon
        const isActive = active === tab.key
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={isActive ? 'page' : undefined}
            className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 transition-all ${
              isActive
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-foreground hover:bg-muted/70'
            }`}
          >
            <span
              className={`flex size-7 shrink-0 items-center justify-center rounded-md text-xs font-bold ${
                isActive ? 'bg-white/20 text-white' : 'bg-muted text-muted-foreground'
              }`}
            >
              <Icon className="size-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1 truncate text-sm font-semibold">
                <span className={isActive ? 'text-indigo-100' : 'text-indigo-600'}>{tab.badge}</span>
                <span className="truncate">{tab.title}</span>
              </div>
              <p
                className={`truncate text-[11px] ${
                  isActive ? 'text-indigo-100/90' : 'text-muted-foreground'
                }`}
              >
                {tab.subtitle}
              </p>
            </div>
          </Link>
        )
      })}
    </nav>
  )
}
