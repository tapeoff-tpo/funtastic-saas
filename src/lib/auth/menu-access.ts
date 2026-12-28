import { cache } from 'react'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { userMenuPermissions, userProfiles } from '@/lib/db/schema'
import { getCurrentUser, type CurrentUser } from './current-user'
import { canEditMenu, canEditNewProducts, canUseMenu, isMenuReadOnly, type MenuAccess } from './menu-permissions'

export const getUserAuthorization = cache(async (userId: string, sessionUser?: CurrentUser) => {
  // Session validation already checks the profile and loads current permissions.
  // Reuse only a matching verified identity, without caching access between requests.
  const verifiedUser = sessionUser ?? await getCurrentUser()
  if (verifiedUser?.id === userId && verifiedUser.authorization) return verifiedUser.authorization
  const [row] = await db.select({
    role: userProfiles.role, deactivatedAt: userProfiles.deactivatedAt, email: userProfiles.email,
    allowedMenus: userMenuPermissions.allowedMenus,
    newProductsReadOnly: sql<boolean | null>`(to_jsonb(${userMenuPermissions})->>'new_products_read_only')::boolean`,
    readOnlyMenus: sql<string[] | null>`to_jsonb(${userMenuPermissions})->'read_only_menus'`,
    canDeletePurchases: userMenuPermissions.canDeletePurchases,
  }).from(userProfiles)
    .leftJoin(userMenuPermissions, eq(userMenuPermissions.userId, userProfiles.id))
    .where(eq(userProfiles.id, userId)).limit(1)
  if (!row) return null
  const access: MenuAccess | null = row.deactivatedAt ? null : {
    superAdmin: row.role === 'super_admin',
    allowedMenus: row.allowedMenus ?? null,
    ...(row.newProductsReadOnly ? { newProductsReadOnly: true } : {}),
    ...(row.readOnlyMenus ? { readOnlyMenus: row.readOnlyMenus } : {}),
    canDeletePurchases: row.canDeletePurchases ?? false,
  }
  return { deactivatedAt: row.deactivatedAt, email: row.email, access }
})

export const getUserMenuAccess = cache(async (userId: string, sessionUser?: CurrentUser): Promise<MenuAccess | null> => {
  return (await getUserAuthorization(userId, sessionUser))?.access ?? null
})

/** Check inside the action as well: Server Action IDs can be posted to other pages. */
export async function assertMenuAccess(...menus: string[]): Promise<void> {
  const user = await getCurrentUser()
  const access = user && !user.mustChangePassword ? await getUserMenuAccess(user.id, user) : null
  if (!access || !menus.some((menu) => canUseMenu(access, menu))) {
    throw new Error('이 메뉴에 접근할 권한이 없습니다. 최고관리자에게 문의해주세요.')
  }
}

export async function assertMenuEdit(...menus: string[]): Promise<void> {
  const user = await getCurrentUser()
  const access = user && !user.mustChangePassword ? await getUserMenuAccess(user.id, user) : null
  if (!menus.some((menu) => canEditMenu(access, menu))) {
    throw new Error('이 메뉴의 수정 권한이 없습니다.')
  }
}

export async function assertNewProductsEdit({ linkedMenu = false } = {}): Promise<void> {
  const user = await getCurrentUser()
  const access = user && !user.mustChangePassword ? await getUserMenuAccess(user.id, user) : null
  if (linkedMenu && access && !isMenuReadOnly(access, '/new-products')) return
  if (!canEditNewProducts(access)) throw new Error('상품관리 수정 권한이 없습니다.')
}
