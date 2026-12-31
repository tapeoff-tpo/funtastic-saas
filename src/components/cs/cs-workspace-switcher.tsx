'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  ClipboardList,
  MessageSquareText,
  PackageCheck,
  RotateCcw,
} from 'lucide-react'

export type CsWorkspaceKey = 'cs' | 'claims' | 'inquiries' | 'office-recall'

interface WorkspaceNavItem {
  key: CsWorkspaceKey
  href: string
  label: string
  subtitle: string
  icon: typeof PackageCheck
  activePillClass: string
  activeBadgeClass: string
}

const WORKSPACE_ITEMS: readonly WorkspaceNavItem[] = [
  {
    key: 'cs',
    href: '/cs',
    label: '상품검수/CS',
    subtitle: '물류 반품·교환 바코드 실물검수',
    icon: PackageCheck,
    activePillClass: 'border-sky-600 bg-sky-600 text-white shadow-xs',
    activeBadgeClass: 'bg-white/20 text-white',
  },
  {
    key: 'claims',
    href: '/orders/claims',
    label: '클레임 관리',
    subtitle: '25개 몰 취소·반품·교환 통합 추적',
    icon: ClipboardList,
    activePillClass: 'border-indigo-600 bg-indigo-600 text-white shadow-xs',
    activeBadgeClass: 'bg-white/20 text-white',
  },
  {
    key: 'inquiries',
    href: '/cs/inquiries',
    label: '문의 관리',
    subtitle: '고객 문의 초안 검수·승인',
    icon: MessageSquareText,
    activePillClass: 'border-slate-900 bg-slate-900 text-white shadow-xs',
    activeBadgeClass: 'bg-white/20 text-white',
  },
  {
    key: 'office-recall',
    href: '/shipping/office-recall',
    label: '회수송장 스캔·폐기',
    subtitle: '사무실 회수송장 폐기·4대 분류',
    icon: RotateCcw,
    activePillClass: 'border-amber-600 bg-amber-600 text-white shadow-xs',
    activeBadgeClass: 'bg-white/20 text-white',
  },
] as const

interface CsWorkspaceSwitcherProps {
  active: CsWorkspaceKey
  badges?: Partial<Record<CsWorkspaceKey, number>>
  rightSlot?: ReactNode
}

export function CsWorkspaceSwitcher({
  active,
  badges,
  rightSlot,
}: CsWorkspaceSwitcherProps) {
  return (
    <nav
      aria-label="CS·클레임·물류 실무 워크스페이스 전환"
      data-testid="cs-workspace-switcher"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {WORKSPACE_ITEMS.map((item) => {
          const isActive = active === item.key
          const Icon = item.icon
          const badgeCount = badges?.[item.key]
          return (
            <Link
              key={item.key}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={`group inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 transition-all ${
                isActive
                  ? item.activePillClass
                  : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:border-slate-300 hover:bg-slate-100/80'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-white' : 'text-slate-500 group-hover:text-slate-800'}`} />
              <div className="flex flex-col leading-tight">
                <span className="flex items-center gap-1.5 text-xs font-extrabold tracking-tight">
                  <span>{item.label}</span>
                  {isActive && (
                    <span className={`rounded px-1 py-0.2 text-[9px] font-bold ${item.activeBadgeClass}`}>
                      현재
                    </span>
                  )}
                  {typeof badgeCount === 'number' && badgeCount > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] font-extrabold tabular-nums ${
                        isActive ? 'bg-white text-slate-900' : 'bg-rose-600 text-white'
                      }`}
                    >
                      {badgeCount}
                    </span>
                  )}
                </span>
                <span
                  className={`hidden text-[10px] font-medium xl:inline ${
                    isActive ? 'text-white/85' : 'text-slate-500'
                  }`}
                >
                  {item.subtitle}
                </span>
              </div>
            </Link>
          )
        })}
      </div>

      {rightSlot && <div className="flex flex-wrap items-center gap-1.5">{rightSlot}</div>}
    </nav>
  )
}
