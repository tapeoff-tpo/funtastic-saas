'use server'

import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getB2bDeposits } from '@/lib/purchasing/b2b-deposits'

export async function refreshB2bDeposits() {
  await assertMenuAccess('/purchasing/deposits')
  await assertMenuAccess('/operations/clients')
  return getB2bDeposits()
}
