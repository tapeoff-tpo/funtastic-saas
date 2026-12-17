import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  purchaseWhere: vi.fn(),
  outgoing: vi.fn(),
  chinaInventory: vi.fn(),
  stockList: vi.fn(),
  latestUpload: vi.fn(),
  roundUploads: vi.fn(),
}))
vi.mock('@/lib/db', () => ({ db: { execute: mocks.execute, select: () => ({ from: () => ({ where: mocks.purchaseWhere }) }) } }))
vi.mock('@/lib/purchasing/items', () => ({ getSkuOutgoingMetrics: mocks.outgoing }))
vi.mock('./short-meeting-china-inventory', () => ({ getShortMeetingChinaInventory: mocks.chinaInventory }))
vi.mock('./short-meeting-stock-list', () => ({ getShortMeetingStockList: mocks.stockList }))
vi.mock('./short-meeting-uploads', () => ({ getLatestShortMeetingUpload: mocks.latestUpload, getShortMeetingRoundUploads: mocks.roundUploads, todayInSeoul: () => '2026-11-11' }))

import { buildShortMeetingDayTotal, buildShortMeetingSnapshot, getShortMeetingData, summarizeMeetingPurchases } from './short-meeting'

describe('short meeting data assembly', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-11T03:00:00Z'))
    mocks.latestUpload.mockResolvedValue({ fileName: 'orders.xlsx', meetingDate: '2026-11-11', appliedAt: '2026-11-11T03:00:00Z', rowCount: 3, rawAvailable: true, items: [
      { sku: 'A', productName: '상품 A', optionName: '빨강', quantity: 4 },
      { sku: 'B', productName: '상품 B', optionName: '파랑', quantity: 3 },
      { sku: 'C', productName: '상품 C', optionName: '단품', quantity: 1 },
    ] })
    mocks.execute.mockResolvedValue({ rows: [
      { sku: 'A', productName: '상품 A', optionName: '빨강', todayOutbound: '4', currentStock: '10', location: 'A-1' },
      { sku: 'B', productName: '상품 B', optionName: '파랑', todayOutbound: '3', currentStock: '2', location: 'B-1' },
      { sku: 'C', productName: '상품 C', optionName: '단품', todayOutbound: '1', currentStock: '20', location: 'C-1' },
    ] })
    mocks.outgoing.mockResolvedValue(new Map([
      ['A', { threeMonthAverageOutgoing: 30, currentMonthOutgoing: 17 }],
      ['B', { threeMonthAverageOutgoing: 60, currentMonthOutgoing: 12 }],
      ['C', { threeMonthAverageOutgoing: 0, currentMonthOutgoing: 1 }],
    ]))
    mocks.chinaInventory.mockResolvedValue([
      { sku: 'A', availableQuantity: 5 },
      { sku: 'A', availableQuantity: 8 },
      { sku: 'B', availableQuantity: 2 },
      { sku: 'OTHER', availableQuantity: 99 },
    ])
    mocks.purchaseWhere.mockResolvedValue([
      { sku: 'A', status: 'inspecting', requestDate: null, outboundExpectedDate: '2026-11-05', rawData: {} },
      { sku: 'A', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-08', rawData: {} },
      { sku: 'B', status: 'purchased', requestDate: '2026-10-01', outboundExpectedDate: null, rawData: {} },
      { sku: 'C', status: 'purchase_completed', requestDate: null, outboundExpectedDate: '2026-10-01', rawData: {} },
    ])
    mocks.stockList.mockResolvedValue(new Map([['A', '일시품절'], ['OTHER', '품절']]))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('joins per-SKU stock, outgoing metrics, purchases, and sheet results without mixing products', async () => {
    const data = await getShortMeetingData('workspace-owner')

    expect(mocks.outgoing).toHaveBeenCalledWith('workspace-owner', ['A', 'B', 'C'], new Date('2026-11-11T03:00:00Z'))
    expect(mocks.chinaInventory).toHaveBeenCalledWith('workspace-owner')
    expect(data.upload?.rawAvailable).toBe(true)
    expect(data.sheetStatus).toBe('available')
    expect(data.summary).toEqual({ productCount: 3, todayOutbound: 8, outOfStockCount: 1, riskCount: 1 })
    expect(data.rows.map((row) => row.sku)).toEqual(['B', 'A', 'C'])
    expect(data.rows[1]).toMatchObject({
      sku: 'A', todayOutbound: 4, currentStock: 10, stockAfterOutbound: 6,
      averageDailyOutbound: 30, monthOutbound: 17, stockStatus: 'risk',
      outOfStock: '일시품절', chinaStock: 13, chinaShipmentDate: '2026-11-08',
      chinaOrderDate: '2026-11-05', chinaOrderStatus: '중국출고완료', location: 'A-1',
    })
    expect(data.rows[0]).toMatchObject({
      sku: 'B', stockAfterOutbound: -1, stockStatus: 'out', outOfStock: null,
      chinaStock: 2, chinaShipmentDate: null, chinaOrderDate: '2026-10-01', chinaOrderStatus: '발주요청',
    })
    expect(data.rows[2]).toMatchObject({
      sku: 'C', stockStatus: 'normal', outOfStock: null, chinaStock: 0,
      chinaOrderDate: null, chinaOrderStatus: null,
    })
  })

  it('distinguishes a failed stock sheet from a successful sheet with no matching SKU', async () => {
    mocks.stockList.mockResolvedValueOnce(new Map())
    const available = await getShortMeetingData('workspace-owner')
    expect(available.sheetStatus).toBe('available')
    expect(available.rows.every((row) => row.outOfStock === null)).toBe(true)

    mocks.stockList.mockRejectedValueOnce(new Error('sheet inaccessible'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const unavailable = await getShortMeetingData('workspace-owner')
    expect(unavailable.sheetStatus).toBe('unavailable')
    expect(unavailable.rows.every((row) => row.outOfStock === null)).toBe(true)
    expect(unavailable.rows.find((row) => row.sku === 'A')).toMatchObject({ chinaStock: 13, monthOutbound: 17, chinaOrderStatus: '중국출고완료' })
  })

  it('does not fall back to unrelated SaaS orders when no file was applied for the selected date', async () => {
    mocks.latestUpload.mockResolvedValueOnce(null)
    const data = await getShortMeetingData('workspace-owner', '2026-11-12')
    expect(mocks.latestUpload).toHaveBeenCalledWith('workspace-owner', '2026-11-12', { round: 1 })
    expect(data).toMatchObject({ meetingDate: '2026-11-12', upload: null, rows: [] })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.outgoing).not.toHaveBeenCalled()
  })

  it('keeps earlier unclassified uploads in their own legacy view', async () => {
    await getShortMeetingData('workspace-owner', '2026-11-11', 'legacy')
    expect(mocks.latestUpload).toHaveBeenCalledWith('workspace-owner', '2026-11-11', { round: null })
  })

  it('loads a specifically selected legacy upload without applying its id to other rounds', async () => {
    await getShortMeetingData('workspace-owner', '2026-11-11', 'legacy', 'previous-upload-id')
    expect(mocks.latestUpload).toHaveBeenLastCalledWith('workspace-owner', '2026-11-11', { round: null, uploadId: 'previous-upload-id' })
    await getShortMeetingData('workspace-owner', '2026-11-11', '1', 'previous-upload-id')
    expect(mocks.latestUpload).toHaveBeenLastCalledWith('workspace-owner', '2026-11-11', { round: 1 })
  })

  it('keeps saved stock while refreshing purchase details for each round', async () => {
    const snapshot = {
      rows: [{ sku: 'A', productName: '상품', optionName: '단품', todayOutbound: 4, currentStock: 12, stockAfterOutbound: 8, averageDailyOutbound: 30, monthOutbound: 7, stockStatus: 'normal', outOfStock: '품절', chinaStock: 5, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: '-' }],
      sheetStatus: 'available', summary: { productCount: 1, todayOutbound: 4, outOfStockCount: 0, riskCount: 0 }, capturedAt: '2026-11-11T01:00:00.000Z',
    }
    mocks.latestUpload.mockResolvedValueOnce({ fileName: 'morning.xlsx', rowCount: 1, appliedAt: '2026-11-11 01:00:00+00', rawAvailable: true, items: [], snapshot })
    const data = await getShortMeetingData('workspace-owner', '2026-11-11', '1')
    expect(mocks.latestUpload).toHaveBeenCalledWith('workspace-owner', '2026-11-11', { round: 1 })
    expect(data).toMatchObject({ rows: [{ ...snapshot.rows[0], chinaShipmentDate: '2026-11-08', chinaOrderStatus: '중국출고완료', chinaOrderDate: '2026-11-05' }], sheetStatus: 'available', snapshotStatus: 'captured', snapshotAt: snapshot.capturedAt })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.stockList).not.toHaveBeenCalled()
    expect(mocks.chinaInventory).not.toHaveBeenCalled()
  })

  it('queries the selected second round and marks older uncaptured uploads as live data', async () => {
    const data = await getShortMeetingData('workspace-owner', '2026-11-11', '2')
    expect(mocks.latestUpload).toHaveBeenCalledWith('workspace-owner', '2026-11-11', { round: 2 })
    expect(data.snapshotStatus).toBe('live-legacy')
    expect(data.snapshotAt).toBeNull()
    expect(data.rows.find((row) => row.sku === 'A')?.currentStock).toBe(10)
  })

  it('keeps morning and afternoon quantities and captured stock independent', async () => {
    const row = { sku: 'A', productName: '상품', optionName: '단품', todayOutbound: 4, currentStock: 20, stockAfterOutbound: 16, averageDailyOutbound: 30, monthOutbound: 7, stockStatus: 'normal', outOfStock: null, chinaStock: 5, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: '-' }
    const summary = { productCount: 1, todayOutbound: 4, outOfStockCount: 0, riskCount: 0 }
    mocks.latestUpload.mockImplementation(async (_user, _date, options) => options.round === 1
      ? { fileName: 'morning.xlsx', rowCount: 1, appliedAt: 'morning', rawAvailable: true, snapshot: { rows: [row], sheetStatus: 'available', summary, capturedAt: '2026-11-11T00:00:00.000Z' } }
      : { fileName: 'afternoon.xlsx', rowCount: 1, appliedAt: 'afternoon', rawAvailable: true, snapshot: { rows: [{ ...row, todayOutbound: 3, currentStock: 10, stockAfterOutbound: 7 }], sheetStatus: 'available', summary: { ...summary, todayOutbound: 3 }, capturedAt: '2026-11-11T06:00:00.000Z' } })
    const first = await getShortMeetingData('workspace-owner', '2026-11-11', '1')
    const second = await getShortMeetingData('workspace-owner', '2026-11-11', '2')
    expect(first.rows[0]).toMatchObject({ todayOutbound: 4, currentStock: 20, stockAfterOutbound: 16 })
    expect(second.rows[0]).toMatchObject({ todayOutbound: 3, currentStock: 10, stockAfterOutbound: 7 })
    expect(first.snapshotAt).toBe('2026-11-11T00:00:00.000Z')
    expect(second.snapshotAt).toBe('2026-11-11T06:00:00.000Z')
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.stockList).not.toHaveBeenCalled()
  })

  it('captures a sheet connection failure instead of treating it as an empty list', async () => {
    mocks.stockList.mockRejectedValueOnce(new Error('unavailable'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const snapshot = await buildShortMeetingSnapshot('workspace-owner', '2026-11-11', [{ sku: 'A', productName: '상품', optionName: '', quantity: 4 }])
    expect(snapshot.sheetStatus).toBe('unavailable')
    expect(snapshot.capturedAt).toBe('2026-11-11T03:00:00.000Z')
    expect(snapshot.rows.find((row) => row.sku === 'A')).toMatchObject({ outOfStock: null, chinaStock: 13 })
  })

  it('enriches the union of both rounds from current stock without mutating inventory', async () => {
    mocks.roundUploads.mockResolvedValueOnce({
      first: { items: [{ sku: 'A', productName: '상품 A', optionName: '옵션', quantity: 4 }, { sku: 'B', productName: '상품 B', optionName: '', quantity: 1 }] },
      second: { items: [{ sku: 'A', productName: '상품 A', optionName: '옵션', quantity: 3 }, { sku: 'C', productName: '상품 C', optionName: '', quantity: 2 }] },
      legacy: { items: [{ sku: 'A', quantity: 999 }] },
    })
    mocks.execute.mockResolvedValueOnce({ rows: [
      { sku: 'A', productName: '상품 A', optionName: '옵션', todayOutbound: '7', currentStock: '10', location: 'A-1' },
      { sku: 'B', productName: '상품 B', optionName: '', todayOutbound: '1', currentStock: '8', location: 'B-1' },
      { sku: 'C', productName: '상품 C', optionName: '', todayOutbound: '2', currentStock: '7', location: 'C-1' },
    ] })
    const result = await buildShortMeetingDayTotal('workspace-owner', '2026-11-11')
    expect(mocks.roundUploads).toHaveBeenCalledWith('workspace-owner', '2026-11-11')
    expect(result).toMatchObject({ firstAvailable: true, secondAvailable: true, sheetStatus: 'available', calculatedAt: '2026-11-11T03:00:00.000Z', quantities: {
      A: { firstQuantity: 4, secondQuantity: 3 }, B: { firstQuantity: 1, secondQuantity: 0 }, C: { firstQuantity: 0, secondQuantity: 2 },
    } })
    expect(result.rows.find((row) => row.sku === 'A')).toMatchObject({ todayOutbound: 7, currentStock: 10, stockAfterOutbound: 3, chinaStock: 13, outOfStock: '일시품절', monthOutbound: 17 })
    expect(result.rows.find((row) => row.sku === 'B')).toMatchObject({ todayOutbound: 1, currentStock: 8, stockAfterOutbound: 7 })
    expect(result.rows.find((row) => row.sku === 'C')).toMatchObject({ todayOutbound: 2, currentStock: 7, stockAfterOutbound: 5 })
    const query = new PgDialect().sqlToQuery(mocks.execute.mock.calls[0][0])
    expect(query.sql.trimStart()).toMatch(/^WITH\b/i)
    expect(query.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i)
    expect(query.params).toContain(JSON.stringify([
      { sku: 'A', productName: '상품 A', optionName: '옵션', quantity: 7 },
      { sku: 'B', productName: '상품 B', optionName: '', quantity: 1 },
      { sku: 'C', productName: '상품 C', optionName: '', quantity: 2 },
    ]))
  })

  it('marks the combined total incomplete when one round is missing', async () => {
    mocks.roundUploads.mockResolvedValueOnce({ first: null, second: { items: [{ sku: 'A', productName: '상품', optionName: '', quantity: 5 }] }, legacy: null })
    const result = await buildShortMeetingDayTotal('workspace-owner', '2026-11-11')
    expect(result.firstAvailable).toBe(false)
    expect(result.secondAvailable).toBe(true)
    expect(result.quantities.A).toEqual({ firstQuantity: null, secondQuantity: 5 })
    expect(result.calculatedAt).toBe('2026-11-11T03:00:00.000Z')
  })

  it('does not query stock or the external sheet when neither round is available', async () => {
    mocks.roundUploads.mockResolvedValueOnce({ first: null, second: null, legacy: null })
    const result = await buildShortMeetingDayTotal('workspace-owner', '2026-11-11')
    expect(result).toEqual({ rows: [], quantities: {}, firstAvailable: false, secondAvailable: false, sheetStatus: 'unavailable', calculatedAt: null })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.stockList).not.toHaveBeenCalled()
  })

  it('handles arbitrary SKU keys as own properties without altering object prototypes', async () => {
    mocks.roundUploads.mockResolvedValueOnce({ first: { items: [{ sku: '__proto__', productName: '상품', optionName: '', quantity: 1 }] }, second: null, legacy: null })
    const result = await buildShortMeetingDayTotal('workspace-owner', '2026-11-11')
    expect(Object.getPrototypeOf(result.quantities)).toBe(Object.prototype)
    expect(Object.hasOwn(result.quantities, '__proto__')).toBe(true)
    expect(result.quantities['__proto__']).toEqual({ firstQuantity: 1, secondQuantity: null })
  })

  it('distinguishes missing domestic inventory from an actual zero balance in the combined view', async () => {
    mocks.roundUploads.mockResolvedValueOnce({
      first: { items: [{ sku: 'A', productName: '미등록', optionName: '', quantity: 1 }, { sku: 'B', productName: '실제 0', optionName: '', quantity: 1 }] },
      second: { items: [] }, legacy: null,
    })
    mocks.execute.mockResolvedValueOnce({ rows: [
      { sku: 'A', productName: '미등록', optionName: '', todayOutbound: '1', currentStock: '0', inventoryKnown: false, location: '-' },
      { sku: 'B', productName: '실제 0', optionName: '', todayOutbound: '1', currentStock: '0', inventoryKnown: true, location: '-' },
    ] })
    const result = await buildShortMeetingDayTotal('workspace-owner', '2026-11-11')
    expect(result.rows.find((row) => row.sku === 'A')).toMatchObject({ inventoryKnown: false, stockStatus: 'normal' })
    expect(result.rows.find((row) => row.sku === 'B')).toMatchObject({ inventoryKnown: true, currentStock: 0, stockAfterOutbound: -1, stockStatus: 'out' })
    const query = new PgDialect().sqlToQuery(mocks.execute.mock.calls[0][0])
    expect(query.sql).toContain('(inv.sku IS NOT NULL) AS "inventoryKnown"')
  })
})

describe('short meeting purchases', () => {
  it('retains requests without a purchase date and includes inspection, excluding purchases at least a calendar month old', () => {
    const rows = summarizeMeetingPurchases([
      { sku: 'A', status: 'purchased', requestDate: '2026-08-01', outboundExpectedDate: null, rawData: {} },
      { sku: 'A', status: 'inspecting', requestDate: null, outboundExpectedDate: '2026-10-12', rawData: {} },
      { sku: 'A', status: 'purchase_completed', requestDate: null, outboundExpectedDate: '2026-10-11', rawData: {} },
      { sku: 'A', status: 'china_arrived', requestDate: '2026-10-10', outboundExpectedDate: null, rawData: { source: 'ecount_purchasing_snapshot_china_arrived' } },
    ], '2026-11-11')
    expect(rows.get('A')).toEqual({
      chinaShipmentDate: null,
      chinaOrderDate: '2026-10-12',
      chinaOrderStatus: '검수',
      stageQuantity: null,
    })
  })

  it('uses the most recent eligible business date and shows its own status', () => {
    const rows = summarizeMeetingPurchases([
      { id: '2', sku: 'A', status: 'purchase_completed', requestDate: null, outboundExpectedDate: '2026-11-14', rawData: {}, createdAt: '2026-11-15T00:00:00Z' },
      { id: '1', sku: 'A', status: 'purchased', requestDate: '2026-11-16', outboundExpectedDate: null, rawData: {}, createdAt: '2026-11-13T00:00:00Z' },
      { id: '3', sku: 'A', status: 'inspecting', requestDate: null, outboundExpectedDate: null, rawData: {}, createdAt: '2026-11-17T00:00:00Z' },
      { id: '4', sku: 'A', status: 'china_arrived', requestDate: null, outboundExpectedDate: '2026-11-11', rawData: { purchaseDate: '2026-10-01' }, createdAt: '2026-11-17T00:00:00Z' },
    ], '2026-11-17')
    expect(rows.get('A')).toMatchObject({ chinaOrderDate: '2026-11-16', chinaOrderStatus: '발주요청' })
  })

  it('breaks same-day or undated ties by creation timestamp and ID without inventing a date', () => {
    const rows = summarizeMeetingPurchases([
      { id: 'a', sku: 'A', status: 'purchased', requestDate: '2026-11-14', outboundExpectedDate: null, rawData: {}, createdAt: '2026-11-14T01:00:00Z' },
      { id: 'b', sku: 'A', status: 'inspecting', requestDate: null, outboundExpectedDate: '2026-11-14', rawData: {}, createdAt: '2026-11-14T01:00:00Z' },
      { id: 'a', sku: 'B', status: 'purchased', requestDate: null, outboundExpectedDate: null, rawData: {}, createdAt: '2026-11-14T01:00:00Z' },
      { id: 'b', sku: 'B', status: 'inspecting', requestDate: null, outboundExpectedDate: null, rawData: {}, createdAt: '2026-11-15T01:00:00Z' },
    ], '2026-11-17')
    expect(rows.get('A')).toMatchObject({ chinaOrderDate: '2026-11-14', chinaOrderStatus: '검수' })
    expect(rows.get('B')).toMatchObject({ chinaOrderDate: null, chinaOrderStatus: '검수' })
  })

  it('aggregates distinct completed outbound dates separately from active purchases', () => {
    const rows = summarizeMeetingPurchases([
      { sku: 'A', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-01', rawData: {} },
      { sku: 'A', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-05', rawData: {} },
      { sku: 'A', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-05', rawData: {} },
      { sku: 'B', status: 'china_arrived', requestDate: null, outboundExpectedDate: '2026-10-30', rawData: {} },
    ], '2026-11-30')
    expect(rows.get('A')).toEqual({ chinaShipmentDate: '2026-11-05, 2026-11-01', chinaOrderDate: null, chinaOrderStatus: '중국출고완료', stageQuantity: null })
    expect(rows.get('B')).toBeUndefined()
  })

  it('uses purchase, received and latest outbound quantities for their respective stages', () => {
    const rows = summarizeMeetingPurchases([
      { sku: 'A', status: 'purchase_completed', requestDate: null, outboundExpectedDate: '2026-11-14', rawData: {}, requestedQuantity: 50, actualPurchaseQuantity: 40 },
      { sku: 'B', status: 'china_arrived', requestDate: null, outboundExpectedDate: '2026-11-14', rawData: {}, requestedQuantity: 50, actualPurchaseQuantity: 40, chinaReceivedQuantity: 35 },
      { sku: 'C', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-15', rawData: { outboundCompletedQuantity: 12 }, requestedQuantity: 50 },
      { sku: 'C', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-15', rawData: { outboundCompletedQuantity: 8 }, requestedQuantity: 50 },
      { sku: 'C', status: 'completed', requestDate: null, outboundExpectedDate: '2026-11-14', rawData: { outboundCompletedQuantity: 99 }, requestedQuantity: 50 },
    ], '2026-11-17')
    expect(rows.get('A')?.stageQuantity).toBe(40)
    expect(rows.get('B')?.stageQuantity).toBe(35)
    expect(rows.get('C')?.stageQuantity).toBe(20)
  })
})
