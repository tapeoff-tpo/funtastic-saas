import { redirect } from 'next/navigation'
import { createClient } from '@/lib/auth/server'
import { getProfile, getWorkspaceUserId, listAdmins } from '@/lib/admin-accounts/queries'
import { AccountsTable } from './accounts-table'
import { CreateAccountDialog } from './create-account-dialog'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { userMenuPermissions } from '@/lib/db/schema'

export const dynamic = 'force-dynamic'

export default async function AccountsPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const me = await getProfile(user.id)
  if (!me || me.role !== 'super_admin' || me.deactivatedAt) {
    redirect('/dashboard')
  }

  const accounts = await listAdmins()
  const workspaceOwnerId = await getWorkspaceUserId(me.id)
  const [permissions, [schema]] = await Promise.all([
    db.select({
      userId: userMenuPermissions.userId,
      allowedMenus: userMenuPermissions.allowedMenus,
      canDeletePurchases: userMenuPermissions.canDeletePurchases,
      readOnlyMenus: sql<string[] | null>`to_jsonb(${userMenuPermissions})->'read_only_menus'`,
      newProductsReadOnly: sql<boolean | null>`(to_jsonb(${userMenuPermissions})->>'new_products_read_only')::boolean`,
    }).from(userMenuPermissions),
    db.execute<{ ready: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'user_menu_permissions'
          AND column_name = 'read_only_menus'
      ) AS ready
    `),
  ])
  const menuPermissions = Object.fromEntries(permissions.map((row) => [row.userId, row.allowedMenus]))
  const purchaseDeletePermissions = Object.fromEntries(permissions.map((row) => [row.userId, row.canDeletePurchases]))

  const readOnlyPermissions = Object.fromEntries(permissions.map((row) => [row.userId, [...new Set([...(row.readOnlyMenus ?? []), ...(row.newProductsReadOnly ? ['/new-products'] : [])])]]))

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold">계정관리</h1>
        </div>
        <CreateAccountDialog />
      </div>

      <AccountsTable accounts={accounts} currentUserId={me.id} workspaceOwnerId={workspaceOwnerId} canDeleteAccounts={process.env.AUTH_PROVIDER === 'local'} menuPermissions={menuPermissions} purchaseDeletePermissions={purchaseDeletePermissions} menuPermissionsReady={schema?.ready === true} readOnlyPermissions={readOnlyPermissions} />
    </div>
  )
}
