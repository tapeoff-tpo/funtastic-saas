import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage } from '@/lib/auth/menu-permissions'
import { HistoricalTradeLink, HistoricalTradeRounds } from '../historical-trade-rounds'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listChinaOutboundShipmentHeaders } from '@/lib/purchasing/saas-china-outbound'
import { listTradeShipments } from '@/lib/trade/trade-shipments'
import { isUnipassConfigured } from '@/lib/trade/unipass'
import { getQuarantineSummaryForBanner } from '@/lib/purchasing/quarantine'
import { ImportDocumentsWorkspace } from './import-documents-workspace'
import { TradeShipmentsPipelineBoard } from './trade-shipments-pipeline-board'
import { InboundPicklistQuickActions } from '@/components/shipping/inbound-picklist-quick-actions'
import { QuarantineAlertMiniBanner } from './quarantine-alert-mini-banner'

export const metadata: Metadata = { title: '무역서류 · 통관·배차 현황' }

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

  const selectedId = Array.isArray(params.shipment) ? params.shipment[0] : params.shipment
  const viewParam = Array.isArray(params.view) ? params.view[0] : params.view
  const activeView: 'pipeline' | 'documents' =
    viewParam === 'documents' || (Boolean(selectedId) && viewParam !== 'pipeline')
      ? 'documents'
      : 'pipeline'

  const [shipments, tradeData, quarantineSummary] = await Promise.all([
    listChinaOutboundShipmentHeaders(workspaceUserId, { confirmedOnly: true }),
    listTradeShipments(workspaceUserId, { limit: 100 }).catch((error) => {
      console.error('[ImportDocumentsPage] listTradeShipments error:', error instanceof Error ? error.message : 'unknown')
      return {
        shipments: [],
        summary: {
          total: 0,
          customsInProgressOrCleared: 0,
          customsCleared: 0,
          customsHold: 0,
          dispatchActiveOrConfirmed: 0,
          dispatchConfirmed: 0,
          pickleConfirmed: 0,
          bulkManualCount: 0,
          upcomingEtaCount: 0,
        },
      }
    }),
    getQuarantineSummaryForBanner(workspaceUserId).catch((error) => {
      console.error('[ImportDocumentsPage] getQuarantineSummaryForBanner error:', error instanceof Error ? error.message : 'unknown')
      return null
    }),
  ])
  const selected = shipments.find((shipment) => shipment.id === selectedId)

  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">무역서류</h1>
        <nav aria-label="무역 화면 전환" className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs">
          <Link
            href="/purchasing/import-documents?view=pipeline"
            aria-current={activeView === 'pipeline' ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
              activeView === 'pipeline'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            통관·배차·입고 파이프라인 ({tradeData.summary.total})
          </Link>
          <Link
            href={
              selected
                ? `/purchasing/import-documents?view=documents&shipment=${encodeURIComponent(selected.id)}`
                : '/purchasing/import-documents?view=documents'
            }
            aria-current={activeView === 'documents' ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
              activeView === 'documents'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            인보이스·한국출고서류
          </Link>
        </nav>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <InboundPicklistQuickActions />
        <Link
          href="/purchasing/quarantine"
          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 transition-colors hover:bg-indigo-100"
        >
          🛡️ 검역·인증 관리
        </Link>
        <HistoricalTradeLink page="import-documents" />
      </div>
    </div>

    <QuarantineAlertMiniBanner summary={quarantineSummary} />

    {activeView === 'pipeline' ? (
      <TradeShipmentsPipelineBoard
        initialShipments={tradeData.shipments}
        initialSummary={tradeData.summary}
        initialUnipassConfigured={isUnipassConfigured()}
      />
    ) : (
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
    )}
  </div>
}
