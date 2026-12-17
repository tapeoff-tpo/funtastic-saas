import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { purchaseRequestItems } from '@/lib/db/schema'
import { getSkuOutgoingMetrics } from '@/lib/purchasing/items'
import { getShortMeetingChinaInventory } from './short-meeting-china-inventory'
import { PURCHASE_REQUEST_STATUS_LABELS, type PurchaseRequestStatus } from '@/lib/purchasing/purchase-request-status'
import { getShortMeetingStockList } from './short-meeting-stock-list'
import { getLatestShortMeetingUpload, getShortMeetingRoundUploads, todayInSeoul, type MeetingRound, type ShortMeetingSnapshot } from './short-meeting-uploads'
import type { ShortMeetingUploadItem } from './short-meeting-upload-parser'

export type { MeetingRound } from './short-meeting-uploads'

export interface ShortMeetingRow {
  sku: string
  productName: string
  optionName: string
  todayOutbound: number
  currentStock: number
  /** False when no matching domestic inventory record exists. */
  inventoryKnown?: boolean
  stockAfterOutbound: number
  averageDailyOutbound: number
  monthOutbound: number
  stockStatus: 'out' | 'risk' | 'normal'
  outOfStock: string | null
  chinaStock: number | null
  stageQuantity?: number | null
  chinaShipmentDate: string | null
  chinaOrderDate: string | null
  chinaOrderStatus: string | null
  location: string
}

export interface ShortMeetingData {
  rows: ShortMeetingRow[]
  sheetStatus: 'available' | 'unavailable'
  meetingDate: string
  snapshotStatus: 'captured' | 'live-legacy' | 'none'
  snapshotAt: string | null
  upload: { id: string; fileName: string; appliedAt: string; rowCount: number; rawAvailable: boolean } | null
  summary: {
    productCount: number
    todayOutbound: number
    outOfStockCount: number
    riskCount: number
  }
  dateLabel: string
}

type ShortMeetingQueryRow = {
  sku: string
  productName: string | null
  optionName: string | null
  todayOutbound: string | number | null
  currentStock: string | number | null
  inventoryKnown?: boolean
  location: string | null
}

export async function getShortMeetingData(userId: string, meetingDate = todayInSeoul(), round: MeetingRound = '1', legacyUploadId?: string): Promise<ShortMeetingData> {
  // The combined view is built from the two separate order lists; it does not
  // combine inventory or any other measurements captured at different times.
  if (round === 'total') return emptyShortMeetingData(meetingDate)
  const upload = await getLatestShortMeetingUpload(userId, meetingDate, {
    round: round === 'legacy' ? null : Number(round) as 1 | 2,
    ...(round === 'legacy' && legacyUploadId ? { uploadId: legacyUploadId } : {}),
  })
  if (!upload) return emptyShortMeetingData(meetingDate)
  const snapshot = upload.snapshot ?? await buildShortMeetingSnapshot(userId, meetingDate, upload.items)
  const rows = upload.snapshot && snapshot.rows.length > 0
    ? await refreshMeetingPurchaseDetails(userId, snapshot.rows)
    : snapshot.rows
  return {
    ...snapshot,
    rows,
    meetingDate,
    snapshotStatus: upload.snapshot ? 'captured' : 'live-legacy',
    snapshotAt: upload.snapshot?.capturedAt ?? null,
    upload: { id: upload.id, fileName: upload.fileName, appliedAt: upload.appliedAt, rowCount: upload.rowCount, rawAvailable: upload.rawAvailable ?? false },
    dateLabel: formatMeetingDate(meetingDate),
  }
}

/** Capture the values displayed for a single order file before it is saved. */
export async function buildShortMeetingSnapshot(userId: string, meetingDate: string, items: ShortMeetingUploadItem[]): Promise<ShortMeetingSnapshot> {
  const stockListPromise = getShortMeetingStockList().catch((error) => {
    console.error('short meeting stock list error:', error)
    return null
  })
  if (items.length === 0) {
    const stockList = await stockListPromise
    return { rows: [], sheetStatus: stockList ? 'available' : 'unavailable', summary: emptySummary(), capturedAt: new Date().toISOString() }
  }
  const result = await db.execute<ShortMeetingQueryRow>(sql`
    WITH today_items AS (
      SELECT item.sku, item."productName" AS product_name, item."optionName" AS option_name,
             item.quantity AS today_outbound
      FROM jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
        AS item(sku text, "productName" text, "optionName" text, quantity numeric)
    ),
    inventory_summary AS (
      SELECT
        sku,
        SUM(available_stock) AS current_stock,
        STRING_AGG(
          DISTINCT COALESCE(NULLIF(sector_code, ''), NULLIF(warehouse_zone, '')),
          ', '
        ) FILTER (WHERE COALESCE(NULLIF(sector_code, ''), NULLIF(warehouse_zone, '')) IS NOT NULL) AS location
      FROM inventory
      WHERE user_id = ${userId}
        AND warehouse_zone IN ('1창고', '쿠팡', '쿠팡창고')
      GROUP BY sku
    )
    SELECT
      ti.sku,
      ti.product_name AS "productName",
      ti.option_name AS "optionName",
      ti.today_outbound::text AS "todayOutbound",
      COALESCE(inv.current_stock, 0)::text AS "currentStock",
      (inv.sku IS NOT NULL) AS "inventoryKnown",
      COALESCE(inv.location, p.warehouse_location, '-') AS location
    FROM today_items ti
    LEFT JOIN inventory_summary inv ON inv.sku = ti.sku
    LEFT JOIN products p ON p.user_id = ${userId} AND p.internal_sku = ti.sku
    ORDER BY
      CASE
        WHEN COALESCE(inv.current_stock, 0) - ti.today_outbound <= 0 THEN 0
        ELSE 2
      END,
      ti.today_outbound DESC,
      ti.product_name
  `)

  const queryRows = resultRows(result)
  const skus = queryRows.map((row) => row.sku)
  if (skus.length === 0) {
    const stockList = await stockListPromise
    return { rows: [], sheetStatus: stockList ? 'available' : 'unavailable', summary: emptySummary(), capturedAt: new Date().toISOString() }
  }

  const [outgoingBySku, chinaInventory, purchases, stockList] = await Promise.all([
    getSkuOutgoingMetrics(userId, skus, new Date(`${meetingDate}T12:00:00+09:00`)),
    getShortMeetingChinaInventory(userId),
    loadMeetingPurchases(userId, skus),
    stockListPromise,
  ])
  const chinaStockBySku = new Map<string, number>()
  for (const item of chinaInventory) {
    chinaStockBySku.set(item.sku, (chinaStockBySku.get(item.sku) ?? 0) + item.availableQuantity)
  }
  const purchaseBySku = summarizeMeetingPurchases(purchases, seoulToday())
  const rows = queryRows.map((row) => {
    const outgoing = outgoingBySku.get(row.sku)
    return { ...toShortMeetingRow(row, {
      monthlyAverage: outgoing?.threeMonthAverageOutgoing ?? 0,
      monthOutbound: outgoing?.currentMonthOutgoing ?? 0,
      chinaStock: chinaStockBySku.get(row.sku) ?? 0,
      purchase: purchaseBySku.get(row.sku),
    }), outOfStock: stockList?.get(row.sku) ?? null }
  }).sort((a, b) => {
    const priority = { out: 0, risk: 1, normal: 2 }
    return priority[a.stockStatus] - priority[b.stockStatus] || b.todayOutbound - a.todayOutbound || a.productName.localeCompare(b.productName, 'ko')
  })
  return {
    rows,
    sheetStatus: stockList ? 'available' : 'unavailable',
    summary: {
      productCount: rows.length,
      todayOutbound: rows.reduce((sum, row) => sum + row.todayOutbound, 0),
      outOfStockCount: rows.filter((row) => row.stockStatus === 'out').length,
      riskCount: rows.filter((row) => row.stockStatus === 'risk').length,
    },
    capturedAt: new Date().toISOString(),
  }
}

export const getCachedShortMeetingData = getShortMeetingData

async function loadMeetingPurchases(userId: string, skus: string[]) {
  return db.select({
    id: purchaseRequestItems.id,
    sku: purchaseRequestItems.sku,
    status: purchaseRequestItems.status,
    requestDate: purchaseRequestItems.requestDate,
    outboundExpectedDate: purchaseRequestItems.outboundExpectedDate,
    requestedQuantity: purchaseRequestItems.requestedQuantity,
    actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
    chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
    rawData: purchaseRequestItems.rawData,
    createdAt: purchaseRequestItems.createdAt,
  }).from(purchaseRequestItems).where(and(
    eq(purchaseRequestItems.userId, userId),
    inArray(purchaseRequestItems.sku, skus),
    inArray(purchaseRequestItems.status, ['purchased', 'purchase_completed', 'inspecting', 'china_arrived', 'outbound_requested', 'completed']),
  ))
}

async function refreshMeetingPurchaseDetails(userId: string, rows: ShortMeetingRow[]): Promise<ShortMeetingRow[]> {
  const purchases = summarizeMeetingPurchases(await loadMeetingPurchases(userId, rows.map((row) => row.sku)), seoulToday())
  return rows.map((row) => {
    const purchase = purchases.get(row.sku)
    return { ...row, stageQuantity: purchase?.stageQuantity ?? null, chinaShipmentDate: purchase?.chinaShipmentDate ?? null, chinaOrderDate: purchase?.chinaOrderDate ?? null, chinaOrderStatus: purchase?.chinaOrderStatus ?? null }
  })
}

export function emptyShortMeetingData(meetingDate = todayInSeoul()): ShortMeetingData {
  return {
    rows: [],
    sheetStatus: 'unavailable',
    meetingDate,
    snapshotStatus: 'none',
    snapshotAt: null,
    upload: null,
    summary: emptySummary(),
    dateLabel: formatMeetingDate(meetingDate),
  }
}

function emptySummary(): ShortMeetingData['summary'] {
  return { productCount: 0, todayOutbound: 0, outOfStockCount: 0, riskCount: 0 }
}

function formatMeetingDate(meetingDate: string): string {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric' })
    .format(new Date(`${meetingDate}T12:00:00+09:00`))
}

export type ShortMeetingRoundQuantities = { firstQuantity: number | null; secondQuantity: number | null }

/** Forecast from current stock and both order files; never write to inventory. */
export async function buildShortMeetingDayTotal(userId: string, meetingDate: string): Promise<{
  rows: ShortMeetingRow[]
  quantities: Record<string, ShortMeetingRoundQuantities>
  firstAvailable: boolean
  secondAvailable: boolean
  sheetStatus: ShortMeetingData['sheetStatus']
  calculatedAt: string | null
}> {
  const uploads = await getShortMeetingRoundUploads(userId, meetingDate)
  const firstAvailable = Boolean(uploads.first)
  const secondAvailable = Boolean(uploads.second)
  const totals = new Map<string, { item: ShortMeetingUploadItem; firstQuantity: number; secondQuantity: number }>()
  for (const [round, upload] of [[1, uploads.first], [2, uploads.second]] as const) {
    for (const item of upload?.items ?? []) {
      const existing = totals.get(item.sku) ?? { item: { ...item, quantity: 0 }, firstQuantity: 0, secondQuantity: 0 }
      if (round === 1) existing.firstQuantity += item.quantity
      else existing.secondQuantity += item.quantity
      existing.item.quantity = existing.firstQuantity + existing.secondQuantity
      if (!Number.isSafeInteger(existing.firstQuantity) || !Number.isSafeInteger(existing.secondQuantity) || !Number.isSafeInteger(existing.item.quantity)) {
        throw new Error('숏미팅 출고수량 합계가 허용 범위를 초과했습니다.')
      }
      if (!existing.item.productName && item.productName) existing.item.productName = item.productName
      if (!existing.item.optionName && item.optionName) existing.item.optionName = item.optionName
      totals.set(item.sku, existing)
    }
  }
  const quantities = Object.fromEntries(Array.from(totals, ([sku, total]) => [sku, {
    firstQuantity: firstAvailable ? total.firstQuantity : null,
    secondQuantity: secondAvailable ? total.secondQuantity : null,
  }]))
  if (totals.size === 0) {
    return { rows: [], quantities, firstAvailable, secondAvailable, sheetStatus: 'unavailable', calculatedAt: null }
  }
  // This is a read-only projection; rows remain provisional until both files exist.
  const snapshot = await buildShortMeetingSnapshot(userId, meetingDate, Array.from(totals.values(), (total) => total.item))
  const rows = snapshot.rows.map((row) => row.inventoryKnown === false ? { ...row, stockStatus: 'normal' as const } : row)
  return { rows, quantities, firstAvailable, secondAvailable, sheetStatus: snapshot.sheetStatus, calculatedAt: snapshot.capturedAt }
}

type MeetingPurchase = {
  id?: string
  sku: string
  status: PurchaseRequestStatus
  requestDate: string | null
  outboundExpectedDate: string | null
  rawData: Record<string, unknown>
  createdAt?: Date | string
  requestedQuantity?: number | null
  actualPurchaseQuantity?: number | null
  chinaReceivedQuantity?: number | null
}

type MeetingPurchaseSummary = {
  chinaShipmentDate: string | null
  chinaOrderDate: string | null
  chinaOrderStatus: string | null
  stageQuantity: number | null
}

/** An unknown purchase date is retained: it is not demonstrably older than one month. */
export function summarizeMeetingPurchases(rows: MeetingPurchase[], today: string): Map<string, MeetingPurchaseSummary> {
  const groups = new Map<string, { shipmentDates: Set<string>; shipments: MeetingPurchase[]; latestOrder: { date: string | null; row: MeetingPurchase } | null }>()
  const cutoff = previousCalendarMonth(today)
  for (const row of rows) {
    const rawPurchaseDate = row.rawData?.purchaseDate
    const recordedPurchaseDate = typeof rawPurchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawPurchaseDate)
      ? rawPurchaseDate : null
    const purchaseDate = recordedPurchaseDate ?? (
      row.rawData?.source === 'ecount_purchasing_snapshot_china_arrived' ? row.requestDate
        : row.status === 'purchase_completed' || row.status === 'inspecting' || row.status === 'china_arrived'
          ? row.outboundExpectedDate : null
    )
    if (row.status !== 'completed' && purchaseDate && purchaseDate <= cutoff) continue
    const group = groups.get(row.sku) ?? { shipmentDates: new Set<string>(), shipments: [], latestOrder: null }
    if (row.status === 'completed') {
      if (row.outboundExpectedDate) { group.shipmentDates.add(row.outboundExpectedDate); group.shipments.push(row) }
    } else {
      const date = purchaseDate ?? (row.status === 'purchased' ? row.requestDate : null)
      const candidate = { date, row }
      if (!group.latestOrder || compareMeetingOrders(candidate, group.latestOrder) > 0) group.latestOrder = candidate
    }
    groups.set(row.sku, group)
  }
  return new Map(Array.from(groups, ([sku, group]) => [sku, {
    chinaShipmentDate: Array.from(group.shipmentDates).sort().reverse().join(', ') || null,
    chinaOrderDate: group.latestOrder?.date ?? null,
    chinaOrderStatus: group.shipmentDates.size > 0 ? PURCHASE_REQUEST_STATUS_LABELS.completed : group.latestOrder ? PURCHASE_REQUEST_STATUS_LABELS[group.latestOrder.row.status] : null,
    stageQuantity: meetingStageQuantity(group),
  }]))
}

function meetingStageQuantity(group: { shipmentDates: Set<string>; shipments: MeetingPurchase[]; latestOrder: { row: MeetingPurchase } | null }): number | null {
  const latestDate = [...group.shipmentDates].sort().at(-1)
  if (latestDate) {
    const values = group.shipments.filter((row) => row.outboundExpectedDate === latestDate).map((row) => {
      const value = row.rawData?.outboundCompletedQuantity
      return value == null || value === '' ? row.chinaReceivedQuantity ?? row.actualPurchaseQuantity ?? row.requestedQuantity : Number(value)
    })
    return values.some((value) => value == null || !Number.isFinite(value)) ? null : values.reduce<number>((sum, value) => sum + Number(value), 0)
  }
  const row = group.latestOrder?.row
  if (!row) return null
  return row.status === 'china_arrived' ? row.chinaReceivedQuantity ?? row.actualPurchaseQuantity ?? row.requestedQuantity ?? null : row.actualPurchaseQuantity ?? row.requestedQuantity ?? null
}

/** Explicit business dates take priority; creation time and ID break ties deterministically. */
function compareMeetingOrders(left: { date: string | null; row: MeetingPurchase }, right: { date: string | null; row: MeetingPurchase }): number {
  if (left.date !== right.date) {
    if (!left.date) return -1
    if (!right.date) return 1
    return left.date.localeCompare(right.date)
  }
  const leftCreated = left.row.createdAt ? new Date(left.row.createdAt).getTime() : 0
  const rightCreated = right.row.createdAt ? new Date(right.row.createdAt).getTime() : 0
  const timeDifference = (Number.isFinite(leftCreated) ? leftCreated : 0) - (Number.isFinite(rightCreated) ? rightCreated : 0)
  return timeDifference || (left.row.id ?? '').localeCompare(right.row.id ?? '')
}

function seoulToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function previousCalendarMonth(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month - 1, 0)).getUTCDate()
  const previous = new Date(Date.UTC(year, month - 2, Math.min(day, lastDay)))
  return previous.toISOString().slice(0, 10)
}

function toShortMeetingRow(row: ShortMeetingQueryRow, data: {
  monthlyAverage: number
  monthOutbound: number
  chinaStock: number
  purchase?: MeetingPurchaseSummary
}): ShortMeetingRow {
  const todayOutbound = toNumber(row.todayOutbound)
  const currentStock = toNumber(row.currentStock)
  // Historical field name retained for callers; this value is a monthly average.
  const averageDailyOutbound = data.monthlyAverage
  const stockAfterOutbound = currentStock - todayOutbound
  const stockStatus = stockAfterOutbound <= 0
    ? 'out'
    : averageDailyOutbound > 0 && stockAfterOutbound <= (averageDailyOutbound / 30) * 7
      ? 'risk'
      : 'normal'

  return {
    sku: row.sku,
    productName: row.productName || '상품명 없음',
    optionName: row.optionName || '단품',
    todayOutbound,
    currentStock,
    inventoryKnown: row.inventoryKnown ?? true,
    stockAfterOutbound,
    averageDailyOutbound,
    monthOutbound: data.monthOutbound,
    stockStatus,
    outOfStock: null,
    chinaStock: data.chinaStock,
    stageQuantity: data.purchase?.stageQuantity ?? null,
    chinaShipmentDate: data.purchase?.chinaShipmentDate ?? null,
    chinaOrderDate: data.purchase?.chinaOrderDate ?? null,
    chinaOrderStatus: data.purchase?.chinaOrderStatus ?? null,
    location: row.location || '-',
  }
}

function resultRows<T>(result: T[] | { rows?: T[] }): T[] {
  return Array.isArray(result) ? result : result.rows ?? []
}

function toNumber(value: string | number | null | undefined): number {
  const number = Number(value ?? 0)
  return Number.isFinite(number) ? number : 0
}
