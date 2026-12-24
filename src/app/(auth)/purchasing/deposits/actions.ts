'use server'

import { revalidatePath } from 'next/cache'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { reactivateQuoteClient } from '@/lib/quotes/store'
import { getB2bDepositOrders, getB2bDeposits } from '@/lib/purchasing/b2b-deposits'

import type { DepositPeriod } from '@/lib/purchasing/deposit-period'

export async function refreshB2bDeposits(period: DepositPeriod) {
  await assertMenuAccess('/purchasing/deposits')
  await assertMenuAccess('/operations/clients')
  return getB2bDeposits(period)
}

export async function lookupB2bDepositOrders(depositId: string) {
  await assertMenuAccess('/purchasing/deposits')
  await assertMenuAccess('/operations/clients')
  return getB2bDepositOrders(depositId)
}

export async function reactivateDepositCustomer(customerId: string): Promise<boolean> {
  await assertMenuAccess('/purchasing/deposits')
  await assertMenuEdit('/operations/clients')
  const user = await getCurrentUser()
  if (!user || typeof customerId !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(customerId)) return false

  const workspaceId = await getWorkspaceUserId(user.id)
  const updated = await reactivateQuoteClient({ id: customerId, userId: workspaceId, actorUserId: user.id })
  if (updated) {
    revalidatePath('/operations/clients')
    revalidatePath('/purchasing/deposits')
  }
  return updated
}
