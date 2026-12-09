import { Suspense } from 'react'
import { CostDashboard } from './cost-dashboard'
import { loadCostRounds } from './dashboard-data'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage, canEditMenu, canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listChinaOutboundShipments } from '@/lib/purchasing/saas-china-outbound'
import { getConfirmedShipmentCost, listShipmentCostHistory, listShipmentCostSellingPrices } from '@/lib/purchasing/shipment-cost-store'
import { getPurchasingItemTradeDataBySku, getPurchasingItemWorksCostsBySku } from '@/lib/purchasing/items'
import { getPriceRegistrationFees } from '@/lib/analytics/price-registration-fees'
import { getCommonPrice, getMallBasePrice, marketplaceFeeId, priceAmount, registrationPriceKey, registrationShippingKey } from '@/lib/analytics/price-registration-values'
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
  const requested = params.shipment ?? params.history
  const selectedId = typeof requested === 'string' && requested !== 'all'
    ? params.shipment == null && !requested.startsWith('imported:') ? 'imported:' + requested : requested
    : undefined
  const rounds = await loadCostRounds(workspaceId)
  const pricedSkus = [...new Set(rounds.flatMap(round => round.rows.filter(row => row.unitKrw != null).map(row => row.sku)))]
  const [sellingPrices, worksCosts] = await Promise.all([
    listShipmentCostSellingPrices(workspaceId, pricedSkus),
    getPurchasingItemWorksCostsBySku(workspaceId, pricedSkus),
  ])
  const registeredPriceSkus = [...sellingPrices].filter(([, entry]) => {
    const registration = entry.registration ?? {}
    return [getCommonPrice(registration), priceAmount(registration['B2B 판매가']), priceAmount(registration['B2C 판매가'])]
      .some(price => price != null && price > 0)
  }).map(([sku]) => sku)
  const selected = selectedId && !selectedId.startsWith('imported:') ? (await listChinaOutboundShipments(workspaceId)).find(s=>s.id===selectedId) : undefined
  const confirmed = selected ? await getConfirmedShipmentCost(workspaceId,selected.id) : null
  return <div className="min-w-0 space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">원가분석</h1></div>
    <CostDashboard rounds={rounds} selected={selectedId} registeredPriceSkus={registeredPriceSkus} worksCosts={Object.fromEntries(worksCosts)} canUpdateWorks={canEditMenu(access, path) && canEditMenu(access, '/costs')}/>
    {selected && confirmed && <details><summary>판매채널별 예상 마진</summary>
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
      <Suspense fallback={<p role="status" className="py-3 text-sm text-muted-foreground">판매채널별 예상 마진을 불러오는 중</p>}>
        <ConfirmedCostDetails workspaceId={workspaceId} shipmentId={selected.id} confirmed={confirmed} />
      </Suspense>
    </details>}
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
