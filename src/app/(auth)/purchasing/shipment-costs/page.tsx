import type { Metadata } from 'next'
import Link from 'next/link'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listChinaOutboundShipments } from '@/lib/purchasing/saas-china-outbound'
import { getConfirmedShipmentCost, listShipmentCostHistory } from '@/lib/purchasing/shipment-cost-store'
import { getPurchasingItemTradeDataBySku, getPurchasingItemWorksCostsBySku } from '@/lib/purchasing/items'
import { ShipmentCostAnalysis } from './shipment-cost-analysis'
import { ImportDocumentEditor } from '../import-documents/import-document-editor'

export const metadata: Metadata = { title: '원가계산' }

export default async function ShipmentCostsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) return null
  const [params, workspaceUserId] = await Promise.all([searchParams, getWorkspaceUserId(user.id)])
  const shipments = await listChinaOutboundShipments(workspaceUserId)
  const selectedId = Array.isArray(params.shipment) ? params.shipment[0] : params.shipment
  const selected = shipments.find((shipment) => shipment.id === selectedId)

  const confirmed = selected ? await getConfirmedShipmentCost(workspaceUserId, selected.id) : null
  const skus = confirmed ? [...new Set(confirmed.result.rows.map(({ sku }) => sku.trim()))] : []
  const [history, works, masterPrices] = selected && confirmed ? await Promise.all([
    listShipmentCostHistory(workspaceUserId, skus, selected.id, confirmed),
    getPurchasingItemWorksCostsBySku(workspaceUserId, skus),
    getPurchasingItemTradeDataBySku(workspaceUserId, skus),
  ]) : [[], new Map<string, number>(), new Map()] as const

  return <div className="min-w-0 space-y-4">
    <h1 className="text-2xl font-semibold">원가계산</h1>
    {selected ? <>
      <Link href="/purchasing/shipment-costs" className="inline-flex text-sm underline">출고 목록으로</Link>
      <div className="rounded-lg border bg-background p-4">
        <h2 className="font-semibold">{selected.displayName || selected.shipmentNo}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{[selected.shipmentNo, selected.plannedOutboundDate, selected.destinationName].filter(Boolean).join(' · ')}</p>
      </div>
      {confirmed ? <ShipmentCostAnalysis confirmed={confirmed} history={history} works={works} masterPrices={masterPrices} />
        : <ImportDocumentEditor key={selected.id} mode="cost" shipmentId={selected.id} />}
    </> : <>
      {selectedId && <p role="alert" className="text-sm text-red-700">출고작업을 찾을 수 없습니다.</p>}
      <section aria-label="출고 건 목록" className="overflow-hidden rounded-lg border bg-background">
        {shipments.length === 0 ? <p className="p-5 text-sm text-muted-foreground">등록된 중국출고 요청이 없습니다.</p> :
          <ul className="divide-y">
            {shipments.map((shipment) => <li key={shipment.id}>
              <Link href={`/purchasing/shipment-costs?shipment=${encodeURIComponent(shipment.id)}`}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-muted">
                <span className="font-medium">{shipment.displayName || shipment.shipmentNo}</span>
                <span className="text-sm text-muted-foreground">{[
                  shipment.displayName ? shipment.shipmentNo : null,
                  shipment.plannedOutboundDate, shipment.destinationName,
                ].filter(Boolean).join(' · ')}</span>
              </Link>
            </li>)}
          </ul>}
      </section>
    </>}
  </div>
}
