import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage } from '@/lib/auth/menu-permissions'
import { HistoricalTradeLink, HistoricalTradeRounds } from '../historical-trade-rounds'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listChinaOutboundShipments } from '@/lib/purchasing/saas-china-outbound'
import { ImportDocumentsWorkspace } from './import-documents-workspace'

export const metadata: Metadata = { title: '무역서류' }

export default async function ImportDocumentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) return null
  const [params, workspaceUserId] = await Promise.all([searchParams, getWorkspaceUserId(user.id)])
  if (typeof params.history === 'string') {
    const access = await getUserMenuAccess(user.id, user)
    if (!access || !canAccessPage(access, '/purchasing/import-documents')) return null
    return <HistoricalTradeRounds page="import-documents" userId={workspaceUserId} selection={params.history} />
  }
  if (params.document === 'board') {
    const post = typeof params.post === 'string' ? '?post=' + encodeURIComponent(params.post) : ''
    redirect('/purchasing/inbound-board' + post)
  }
  const shipments = (await listChinaOutboundShipments(workspaceUserId)).filter(
    (shipment) => shipment.status === 'ready' || shipment.status === 'dispatched',
  )
  const selectedId = Array.isArray(params.shipment) ? params.shipment[0] : params.shipment
  const selected = shipments.find((shipment) => shipment.id === selectedId)

  return <div className="min-w-0 space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">무역서류</h1><HistoricalTradeLink page="import-documents" /></div>
    <ImportDocumentsWorkspace
      key={selected?.id ?? 'none'}
      selectedShipmentId={selected?.id ?? ''}
      invalidSelection={Boolean(selectedId && !selected)}
      shipments={shipments.map((shipment) => ({
        id: shipment.id,
        label: [
          shipment.displayName || shipment.shipmentNo,
          shipment.displayName ? shipment.shipmentNo : null,
          shipment.plannedOutboundDate,
          shipment.destinationName,
        ].filter(Boolean).join(' · '),
      }))}
    />
  </div>
}
