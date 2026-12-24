'use server'

import { assertMenuAccess } from '@/lib/auth/menu-access'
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
