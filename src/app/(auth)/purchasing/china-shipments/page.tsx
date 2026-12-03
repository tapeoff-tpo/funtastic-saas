import type { Metadata } from 'next'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { resolveChinaShipmentPeriod } from '@/lib/purchasing/china-shipment-period'
import {
  getActiveChinaOutboundShipment,
  listSaasChinaOutboundWarehouses,
  listChinaOutboundShipments,
} from '@/lib/purchasing/saas-china-outbound'
import { ChinaShipmentsBoard, type ChinaShipmentListItem, type ChinaShipmentStage } from './china-shipments-board'

import { loadChinaShipmentDetailView, loadChinaShipmentStockItems } from './china-shipment-data'

export const metadata: Metadata = {
  title: '중국출고',
}

export default async function ChinaShipmentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) return null

  const params = await searchParams
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const listPeriod = resolveChinaShipmentPeriod({
    period: stringParam(params.period), from: stringParam(params.from), to: stringParam(params.to),
  }, today)
  const showCreate = stringParam(params.create) === '1'
  const selectedShipmentId = showCreate ? undefined : parseShipmentId(stringParam(params.shipment))
  const selectedStep = parseShipmentStage(stringParam(params.step))
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const selectedShipmentPromise = selectedShipmentId ? loadChinaShipmentDetailView(workspaceUserId, selectedShipmentId) : Promise.resolve(null)
  const loadShipmentList = () => listChinaOutboundShipments(workspaceUserId, { createdFrom: listPeriod.from, createdTo: listPeriod.to })
  // The list is hidden during packing and creation. A missing/unauthorized detail
  // still falls back to the normal list instead of showing an empty workspace.
  const shipmentsPromise = showCreate || listPeriod.error ? Promise.resolve([])
    : selectedShipmentId ? selectedShipmentPromise.then((detail) => detail ? [] : loadShipmentList())
      : loadShipmentList()
  const [stockItems, shipments, selectedShipment, outboundWarehouses, activeShipment] = await Promise.all([
    showCreate ? loadChinaShipmentStockItems(workspaceUserId) : Promise.resolve([]),
    shipmentsPromise,
    selectedShipmentPromise,
    listSaasChinaOutboundWarehouses(workspaceUserId),
    getActiveChinaOutboundShipment(workspaceUserId),
  ])
  const shipmentItems: ChinaShipmentListItem[] = shipments.map((shipment) => ({
    id: shipment.id,
    displayName: shipment.displayName,
    shipmentNo: shipment.shipmentNo,
    status: shipment.status,
    originWarehouseCode: shipment.originWarehouseCode,
    destinationName: shipment.destinationName,
    plannedOutboundDate: shipment.plannedOutboundDate,
    createdAt: shipment.createdAt.toISOString(),
    itemCount: shipment.itemCount,
    reservedQuantity: shipment.reservedQuantity,
    packedQuantity: shipment.packedQuantity,
  }))

  return (
    <div className="space-y-4">
      <header>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">중국출고</h1>
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">SaaS 재고 전용</span>
        </div>
        <details className="mt-2 max-w-2xl text-sm text-muted-foreground">
          <summary className="w-fit cursor-pointer font-medium">출고 등록·삭제 안내</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>진행 중인 출고는 출고완료로 재고를 차감하거나 삭제한 뒤 새 출고를 등록할 수 있습니다.</li>
            <li>출고완료 전 삭제하면 예약 재고가 풀립니다. 출고완료 또는 원가확정 후에는 삭제할 수 없습니다.</li>
            <li>신규 제목은 출고예정일에 맞춰 ‘2026-12-03 중국출고’ 형식으로 생성됩니다.</li>
          </ul>
        </details>
      </header>

      <ChinaShipmentsBoard
        inventoryItems={stockItems}
        shipments={shipmentItems}
        selectedShipment={selectedShipment}
        selectedStep={selectedStep}
        showCreate={showCreate}
        activeShipmentNo={activeShipment?.shipmentNo}
        listPeriod={listPeriod}
        initialInventoryId={showCreate ? parseShipmentId(stringParam(params.inventoryId)) : undefined}
        outboundWarehouses={outboundWarehouses}
      />
    </div>
  )
}

function stringParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

function parseShipmentId(value: string | undefined) {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : undefined
}

function parseShipmentStage(value: string | undefined): ChinaShipmentStage {
  if (value === 'items' || value === 'boxes' || value === 'pallets' || value === 'summary') return value
  if (value === 'setup' || value === 'packing') return 'items'
  return 'items'
}
