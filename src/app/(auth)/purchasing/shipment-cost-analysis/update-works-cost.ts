'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { client } from '@/lib/db'
import { REGISTRATION_CATALOG_TAG } from '@/lib/operations/registration-groups'
import { updatePurchasingItem } from '@/lib/purchasing/items'
import { loadCostRounds } from './dashboard-data'

export async function updateWorksCost(sku: string, roundId: string) {
  const user = await getCurrentUser()
  const access = user ? await getUserMenuAccess(user.id, user) : null
  if (!user || !canEditMenu(access, '/costs') || !canEditMenu(access, '/purchasing/shipment-cost-analysis')) {
    return { error: '원가를 수정할 권한이 없습니다.' }
  }

  const userId = await getWorkspaceUserId(user.id)
  const [rounds, [item]] = await Promise.all([
    loadCostRounds(userId),
    client<{ id: string }[]>`select id from products where user_id = ${userId} and internal_sku = ${sku}`,
  ])
  const amount = Math.round(rounds.find(round => round.id === roundId)?.rows.find(row => row.sku === sku && row.unitKrw != null)?.unitKrw ?? 0)
  if (!item || !Number.isSafeInteger(amount) || amount <= 0) return { error: '품목 또는 회차 원가를 확인해 주세요.' }

  const saved = await updatePurchasingItem({ userId, id: item.id, data: { 'works 신규 원가': String(amount) } })
  if (!saved) return { error: '품목을 찾을 수 없습니다.' }
  revalidateTag(REGISTRATION_CATALOG_TAG, { expire: 0 })
  revalidatePath('/costs')
  revalidatePath('/purchasing/shipment-cost-analysis')
  return { amount }
}
