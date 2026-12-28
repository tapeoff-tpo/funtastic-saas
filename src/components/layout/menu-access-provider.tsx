'use client'

import { createContext, useContext, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { UNRESTRICTED_MENU_ACCESS, type MenuAccess } from '@/lib/auth/menu-permissions'

export const MENU_ACCESS_POLL_INTERVAL_MS = 5 * 60_000

const MenuAccessContext = createContext<MenuAccess>(UNRESTRICTED_MENU_ACCESS)
export const useMenuAccess = () => useContext(MenuAccessContext)

export function MenuAccessProvider({ initialAccess, children }: { initialAccess: MenuAccess; children: React.ReactNode }) {
  const sourceKey = JSON.stringify(initialAccess)
  const [snapshot, setSnapshot] = useState({ sourceKey, access: initialAccess })
  const access = snapshot.sourceKey === sourceKey ? snapshot.access : initialAccess
  const router = useRouter()
  useEffect(() => {
    const controller = new AbortController()
    let refreshing = false
    let last = JSON.stringify(initialAccess)
    let lastCheckedAt = Date.now()

    async function refresh() {
      if (document.hidden || refreshing) return
      const now = Date.now()
      if (now - lastCheckedAt < MENU_ACCESS_POLL_INTERVAL_MS) return
      refreshing = true
      lastCheckedAt = now
      try {
        const response = await fetch('/api/menu-access', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) return
        const next: MenuAccess = await response.json()
        if (controller.signal.aborted) return
        if (JSON.stringify(next) !== last) {
          last = JSON.stringify(next)
          setSnapshot({ sourceKey, access: next })
          router.refresh()
        }
      } catch { /* Server checks still apply while offline. */ }
      finally { refreshing = false }
    }

    const timer = window.setInterval(() => void refresh(), MENU_ACCESS_POLL_INTERVAL_MS)
    const onVisibilityOrFocus = () => {
      if (!document.hidden && Date.now() - lastCheckedAt >= MENU_ACCESS_POLL_INTERVAL_MS) {
        void refresh()
      }
    }
    window.addEventListener('focus', onVisibilityOrFocus)
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', onVisibilityOrFocus)
      document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    }
  }, [initialAccess, sourceKey, router])
  return <MenuAccessContext.Provider value={access}>{children}</MenuAccessContext.Provider>
}
