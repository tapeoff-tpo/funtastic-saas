import { redirect } from 'next/navigation'
import { TaxWorkflow } from '@/app/deposit-preview/tax-workflow'
import { lookupB2bDepositOrders, reactivateDepositCustomer, refreshB2bDeposits } from './actions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { assertMenuAccess, getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { listQuoteClients } from '@/lib/quotes/store'

export const metadata = { title: '입금·세금계산서' }

export default async function DepositsPage() {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  await assertMenuAccess('/purchasing/deposits')
  await assertMenuAccess('/operations/clients')
  const workspaceId = await getWorkspaceUserId(user.id)
  const [directory, access] = await Promise.all([listQuoteClients(workspaceId), getUserMenuAccess(user.id, user)])
  const customers = directory.map((client) => ({
    id: client.id,
    name: client.clientName,
    dormant: client.dormant,
    contact: client.contactName || client.representativeName,
    businessNo: client.businessRegistrationNumber,
    b2bPin: client.b2bPin,
  }))

  return <TaxWorkflow customers={customers} workspaceId={workspaceId} snapshotOwnerId={user.id} refreshDepositsAction={refreshB2bDeposits} lookupOrdersAction={lookupB2bDepositOrders}
    reactivateCustomerAction={canEditMenu(access, '/operations/clients') ? reactivateDepositCustomer : undefined} />
}
