import type { Metadata } from 'next'
import Link from 'next/link'
import { Building2, SlidersHorizontal, Store, UserCog, ListChecks, ArrowUpRight } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage } from '@/lib/auth/menu-permissions'

export const metadata: Metadata = {
  title: '설정',
}

const SETTINGS_CARDS = [
  {
    href: '/settings/market-settings',
    title: '마켓 · 수수료 설정',
    description: '쇼핑몰별 수수료율, 정산 기준, 매출보고 매핑 옵션을 관리합니다.',
    icon: SlidersHorizontal,
  },
  {
    href: '/settings/marketplaces',
    title: '마켓연동 관리',
    description: '오픈마켓·도매몰 API/RPA 계정 연동 상태와 인증 정보를 관리합니다.',
    icon: Store,
  },
  {
    href: '/settings/company',
    title: '회사 · 사업자 설정',
    description: '법인/개인 사업자 기본 정보 및 출고지·발신 정보를 관리합니다.',
    icon: Building2,
  },
  {
    href: '/settings/account',
    title: '계정 설정',
    description: '로그인 계정 보안, 비밀번호 변경 등 개인 계정 설정을 관리합니다.',
    icon: UserCog,
  },
  {
    href: '/settings/menu',
    title: '메뉴 설정',
    description: '사이드바 메뉴 순서 초기화 및 기본 화면 구성을 관리합니다.',
    icon: ListChecks,
  },
] as const

export default async function SettingsPage() {
  const user = await getCurrentUser()
  const access = user ? await getUserMenuAccess(user.id) : null
  const visibleCards = access
    ? SETTINGS_CARDS.filter((card) => canAccessPage(access, card.href))
    : SETTINGS_CARDS

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold tracking-tight">설정</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          마켓연동·수수료·회사·계정·메뉴 설정을 한곳에서 관리합니다.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visibleCards.map((card) => {
          const Icon = card.icon
          return (
            <Link
              key={card.href}
              href={card.href}
              className="group flex flex-col justify-between rounded-xl border bg-card p-4 shadow-xs transition-colors hover:border-primary/40 hover:bg-muted/30"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-4" />
                    </span>
                    <h2 className="text-sm font-bold text-foreground">{card.title}</h2>
                  </div>
                  <ArrowUpRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" />
                </div>
                <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
                  {card.description}
                </p>
              </div>
            </Link>
          )
        })}
      </div>
    </div>
  )
}
