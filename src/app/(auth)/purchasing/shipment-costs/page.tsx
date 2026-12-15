import { expectedInboundDate } from '@/lib/purchasing/inbound-schedule'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage } from '@/lib/auth/menu-permissions'
import { HistoricalTradeRounds, listImportedTradeRounds, mergeTradeRoundList } from '../historical-trade-rounds'
import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listChinaOutboundShipmentHeaders } from '@/lib/purchasing/saas-china-outbound'
import { getConfirmedShipmentCost, listConfirmedShipmentCostIds } from '@/lib/purchasing/shipment-cost-store'
import { ImportDocumentEditor } from '../import-documents/import-document-editor'

function formatWeeklyRate(week: string | null, rate: number | null) {
  if (!week || rate == null) return null
  const thursday = new Date(week + 'T00:00:00Z')
  if (!Number.isFinite(thursday.getTime())) return null
  thursday.setUTCDate(thursday.getUTCDate() + 3)
  const year = thursday.getUTCFullYear()
  const weekNumber = Math.ceil(((thursday.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7)
  return `${weekNumber}주차 · ${rate.toFixed(2)}원/위안`
}

export const metadata: Metadata = { title: '원가계산' }

export default async function ShipmentCostsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) return null
  const [params, workspaceUserId] = await Promise.all([searchParams, getWorkspaceUserId(user.id)])
  if (typeof params.shipment === 'string' && params.shipment.startsWith('imported:') || typeof params.history === 'string' && params.history !== 'all') {
    const access = await getUserMenuAccess(user.id, user)
    if (!access || !canAccessPage(access, '/purchasing/shipment-costs')) return null
    return <HistoricalTradeRounds page="shipment-costs" userId={workspaceUserId} selection={String(params.shipment ?? params.history)} />
  }
  const selectedId = Array.isArray(params.shipment) ? params.shipment[0] : params.shipment
  const [selected] = selectedId ? await listChinaOutboundShipmentHeaders(workspaceUserId, { shipmentId: selectedId }) : []
  const confirmed = selected ? await getConfirmedShipmentCost(workspaceUserId, selected.id) : null
  const editing = Boolean(confirmed && params.view === 'edit')
  if (selected && confirmed && !editing) {
    redirect(`/purchasing/shipment-cost-analysis?shipment=${encodeURIComponent(selected.id)}`)
  }

  const [shipments, imported, confirmedShipmentIds] = selected ? [[], [], []] : await Promise.all([
    listChinaOutboundShipmentHeaders(workspaceUserId),
    listImportedTradeRounds(workspaceUserId, false),
    listConfirmedShipmentCostIds(workspaceUserId),
  ])
  const confirmedIds = new Set(confirmedShipmentIds)
  const rounds = mergeTradeRoundList(shipments.map((shipment) => ({
    id: shipment.id,
    label: shipment.displayName || shipment.shipmentNo,
    date: shipment.plannedOutboundDate ?? shipment.createdAt.toISOString().slice(0, 10),
    confirmed: confirmedIds.has(shipment.id),
    detail: [shipment.displayName ? shipment.shipmentNo : null, shipment.destinationName].filter(Boolean).join(' · '),
    status: confirmedIds.has(shipment.id) ? '원가 확정' : '검토 필요',
  })), imported.map((round) => ({
    ...round,
    confirmed: false,
    detail: formatWeeklyRate(round.week, round.rate) ?? '적용 환율 미등록',
    status: round.hasCost ? '계산 완료' : '검토 필요',
  })))

  return <div className="min-w-0 space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">원가계산</h1><Link href="/purchasing/shipment-cost-analysis" className="rounded border bg-background px-3 py-1.5 text-sm">원가분석 대시보드</Link></div>
    {selected ? <>
      <Link href="/purchasing/shipment-costs" className="inline-flex text-sm underline">출고 목록으로</Link>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-4">
        <div>
          <h2 className="font-semibold">{selected.displayName || selected.shipmentNo}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{[selected.shipmentNo, selected.plannedOutboundDate, selected.destinationName].filter(Boolean).join(' · ')}</p>
        </div>
        {editing && <Link href={`/purchasing/shipment-cost-analysis?shipment=${encodeURIComponent(selected.id)}`}
          className="rounded border bg-background px-3 py-1.5 text-sm">수정 취소</Link>}
      </div>
      <ImportDocumentEditor key={selected.id} mode="cost" shipmentId={selected.id}
        costEdit={confirmed ? { bl: confirmed.bl, date: confirmed.date, confirmedAt: confirmed.confirmedAt, inputs: confirmed.inputs } : undefined} />
    </> : <>
      {selectedId && <p role="alert" className="text-sm text-red-700">출고작업을 찾을 수 없습니다.</p>}
      <section aria-label="출고 건 목록" className="overflow-hidden rounded-lg border bg-background">
        {!rounds.length ? <p className="p-5 text-sm text-muted-foreground">등록된 중국출고 요청이 없습니다.</p> :
          <ul className="divide-y">
            {rounds.map((round) => {
              const arrival = expectedInboundDate(round.date)
              return <li key={round.id}>
              <Link href={`/purchasing/shipment-costs?shipment=${encodeURIComponent(round.id)}`}
                className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${round.confirmed ? 'bg-amber-50 hover:bg-amber-100' : 'hover:bg-muted'}`}>
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-medium">{round.label}</span>
                  <span className="text-sm text-muted-foreground">{arrival ? `입고예정 ${arrival}` : '입고예정일 미정'}</span>
                </span>
                <span className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="tabular-nums text-muted-foreground">{round.detail}</span>
                  <span className={round.status === '검토 필요' ? 'rounded bg-amber-100 px-2 py-1 text-amber-900' : 'text-muted-foreground'}>{round.status}</span>
                </span>
              </Link>
            </li>
            })}
          </ul>}
      </section>
    </>}
  </div>
}
