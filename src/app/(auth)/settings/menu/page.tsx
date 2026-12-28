import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getSidebarMenuOrder } from '@/lib/settings/sidebar-menu-settings'
import { MenuOrderSettings } from './menu-order-settings'

export const metadata: Metadata = {
  title: '메뉴 설정',
}

export default async function MenuSettingsPage() {
  const user = await getCurrentUser()
  const initialOrder = user ? await getSidebarMenuOrder(user.id).catch(() => null) : null

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold">메뉴</h1>
      </div>
      <MenuOrderSettings initialOrder={initialOrder} />
    </div>
  )
}
