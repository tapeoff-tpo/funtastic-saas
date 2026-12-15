import { redirect } from 'next/navigation'
import { TaxWorkflow } from '@/app/deposit-preview/tax-workflow'
import { DepositTable } from '@/components/deposit-table'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { listQuoteClients } from '@/lib/quotes/store'

export const metadata = { title: '입금' }

export default async function DepositsPage() {
  if (process.env.NODE_ENV !== 'development') return <DepositTable deposits={[]} />

  const user = await getCurrentUser()
  if (!user) redirect('/login')

  await assertMenuAccess('/purchasing/deposits')
  await assertMenuAccess('/operations/clients')
  const workspaceId = await getWorkspaceUserId(user.id)
  const directory = await listQuoteClients(workspaceId)
  const customers = directory.map((client) => ({
    id: client.id,
    name: client.clientName,
    contact: client.contactName || client.representativeName,
    businessNo: client.businessRegistrationNumber,
  }))

  return <TaxWorkflow customers={customers} workspaceId={workspaceId} />
}
