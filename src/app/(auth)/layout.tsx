import { redirect } from 'next/navigation'
import { createClient } from '@/lib/auth/server'
import { AppShell } from '@/components/layout/app-shell'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserAuthorization } from '@/lib/auth/menu-access'
import { getSidebarMenuOrder } from '@/lib/settings/sidebar-menu-settings'
import { getCachedDatabaseStorageHealth } from '@/lib/db/storage-health'

export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const user = await getCurrentUser()

  if (!user) {
    redirect('/login')
  }

  // Block deactivated accounts (defense-in-depth alongside Supabase ban)
  const authorization = await getUserAuthorization(user.id, user)
  if (authorization?.deactivatedAt) {
    const supabase = await createClient()
    await supabase.auth.signOut()
    redirect('/login?reason=deactivated')
  }

  if (user.mustChangePassword) {
    redirect('/change-password')
  }

  if (!authorization?.access) redirect('/login')

  // Reuse menu order preloaded by validateLocalSession (0 extra DB round-trips);
  // storage health uses a 10-minute server cache so normal loads add 0ms DB overhead.
  const [initialMenuOrder, dbStorageHealth] = await Promise.all([
    user.sidebarMenuOrder !== undefined
      ? Promise.resolve(user.sidebarMenuOrder)
      : getSidebarMenuOrder(user.id).catch(() => null),
    getCachedDatabaseStorageHealth(),
  ])

  return (
    <AppShell
      menuAccess={authorization.access}
      initialMenuOrder={initialMenuOrder}
      dbStorageHealth={dbStorageHealth}
    >
      {children}
    </AppShell>
  )
}
