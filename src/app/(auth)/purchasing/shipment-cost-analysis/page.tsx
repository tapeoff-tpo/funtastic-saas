import { HistoricalTradeLink, HistoricalTradeRounds } from '../historical-trade-rounds'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage, canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listChinaOutboundShipments } from '@/lib/purchasing/saas-china-outbound'
import { getConfirmedShipmentCost, listConfirmedShipmentCostIds, listShipmentCostHistory, listShipmentCostSellingPrices } from '@/lib/purchasing/shipment-cost-store'
import { getPurchasingItemTradeDataBySku, getPurchasingItemWorksCostsBySku } from '@/lib/purchasing/items'
import { getPriceRegistrationFees } from '@/lib/analytics/price-registration-fees'
import { getMallBasePrice, marketplaceFeeId, priceAmount, registrationPriceKey, registrationShippingKey } from '@/lib/analytics/price-registration-values'
import { findMarketplaceProductIds, getManualRegistrationTargets } from '../../analytics/price-table/price-table-columns'
import { ShipmentCostAnalysis } from './shipment-cost-analysis'

const path = '/purchasing/shipment-cost-analysis'
export const metadata: Metadata = { title: '원가분석' }

export default async function ShipmentCostAnalysisPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) return null
  const access = await getUserMenuAccess(user.id, user)
  if (!access || !canAccessPage(access, path)) return null
  const [params, workspaceId] = await Promise.all([searchParams, getWorkspaceUserId(user.id)])
  if (typeof params.history === 'string') return <HistoricalTradeRounds page="shipment-cost-analysis" userId={workspaceId} selection={params.history} />
  const [shipments, confirmedIds] = await Promise.all([
    listChinaOutboundShipments(workspaceId),
    listConfirmedShipmentCostIds(workspaceId),
  ])
  const ids = new Set(confirmedIds)
  const confirmedShipments = shipments.filter(({ id }) => ids.has(id))
  const selectedId = Array.isArray(params.shipment) ? params.shipment[0] : params.shipment
  const selected = confirmedShipments.find(({ id }) => id === selectedId)
  const confirmed = selected ? await getConfirmedShipmentCost(workspaceId, selected.id) : null

  return <div className="min-w-0 space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">원가분석</h1><HistoricalTradeLink page="shipment-cost-analysis" /></div>
    {selected && confirmed ? <>
      <Link href={path} className="text-sm underline">확정 회차 목록으로</Link>
      <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
        <div>
          <h2 className="font-semibold">{selected.displayName || selected.shipmentNo}</h2>
          <p className="text-sm text-muted-foreground">{selected.shipmentNo} · 원가 확정</p>
        </div>
        {canUseMenu(access, '/purchasing/shipment-costs') &&
          <Link href={`/purchasing/shipment-costs?shipment=${encodeURIComponent(selected.id)}&view=edit`}
            className="rounded border bg-background px-3 py-1.5 text-sm">원가 수정하기</Link>}
      </div>
      <ConfirmedCostDetails workspaceId={workspaceId} shipmentId={selected.id} confirmed={confirmed} />
    </> : <section className="overflow-hidden rounded-lg border bg-background" aria-label="확정 회차">
      {selectedId && <p role="alert" className="p-4 text-sm">확정된 원가를 찾을 수 없습니다.</p>}
      {confirmedShipments.length ? <ul className="divide-y">
        {confirmedShipments.map((shipment) => <li key={shipment.id}>
          <Link href={`${path}?shipment=${encodeURIComponent(shipment.id)}`}
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-amber-50">
            <span className="font-medium">{shipment.displayName || shipment.shipmentNo}</span>
            <span className="text-sm text-muted-foreground">{[shipment.shipmentNo, shipment.plannedOutboundDate].filter(Boolean).join(' · ')}</span>
          </Link>
        </li>)}
      </ul> : <p className="p-4 text-sm text-muted-foreground">확정된 원가 회차가 없습니다.</p>}
    </section>}
  </div>
}

async function ConfirmedCostDetails({ workspaceId, shipmentId, confirmed }: {
  workspaceId: string
  shipmentId: string
  confirmed: NonNullable<Awaited<ReturnType<typeof getConfirmedShipmentCost>>>
}) {
  const skus = [...new Set(confirmed.result.rows.map(({ sku }) => sku.trim()))]
  const [history, works, masterPrices, sellingPrices, fees] = await Promise.all([
    listShipmentCostHistory(workspaceId, skus, shipmentId, confirmed),
    getPurchasingItemWorksCostsBySku(workspaceId, skus),
    getPurchasingItemTradeDataBySku(workspaceId, skus),
    listShipmentCostSellingPrices(workspaceId, skus),
    getPriceRegistrationFees(workspaceId),
  ])
  const targets = getManualRegistrationTargets('상품등록').filter(({ id }) => id !== 'b2b' && id !== 'b2c')
  const channels = new Map([...sellingPrices].flatMap(([sku, { registration }]) => {
    if (!registration) return []
    const identifiers = Object.fromEntries(Object.entries(registration).filter(([, value]) => typeof value === 'string')) as Record<string, string>
    return [[sku, targets.flatMap((target) => {
      const registrationNumbers = [...new Set(findMarketplaceProductIds(identifiers, target).map(({ value }) => value))]
      if (!registrationNumbers.length) return []
      const price = priceAmount(registration[registrationPriceKey(target.id)]) ?? getMallBasePrice(registration, target.id, target.valueKey)
      return [{
        id: target.id, label: target.label, registrationNumbers, price: price !== null && price > 0 ? price : null,
        fee: fees[marketplaceFeeId(target.id)] ?? null,
        shipping: priceAmount(registration[registrationShippingKey(target.id)]),
      }]
    })] as const]
  }))
  return <ShipmentCostAnalysis confirmed={confirmed} history={history} works={works}
    masterPrices={masterPrices} sellingPrices={new Map([...sellingPrices].map(([sku, { b2b, b2c }]) => [sku, { b2b, b2c }]))} channels={channels} />
}
