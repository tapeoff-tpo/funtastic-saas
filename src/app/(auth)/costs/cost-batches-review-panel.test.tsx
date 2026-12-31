import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CostBatchesReviewPanel } from './cost-batches-review-panel'
import type {
  CostImportBatchItemView,
  CostImportBatchSummaryRow,
  CostImportGlobalSummary,
} from '@/lib/costs/cost-import-types'

const refreshMock = vi.fn()
const fetchMock = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshMock, push: vi.fn() }),
}))

const sampleBatches: CostImportBatchSummaryRow[] = [
  {
    id: 'batch-1',
    batchCode: '261202-위해',
    title: '12/08 입고리스트 - 261202-위해 (파레트)',
    arrivalDate: '2026-12-08',
    loadingType: 'pallet',
    totalBlCbm: 15.2,
    namhwaTotalKrw: 2100000,
    importVatKrw: 500000,
    inlandTransportKrw: 200000,
    allocatedLogisticsAd1Krw: 1800000,
    isProvisional: false,
    itemCount: 2,
    status: 'pending_review',
    notes: null,
    pendingCount: 2,
    confirmedCount: 0,
    heldCount: 0,
    spikeCount: 1,
    dropCount: 0,
    newProductCount: 1,
    noPalletSavingsCount: 0,
    normalCount: 0,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:00:00Z',
  },
  {
    id: 'batch-2',
    batchCode: '261228-위해',
    title: '12/31 입고리스트 - 261228-위해 (무파레트(벌크))',
    arrivalDate: '2026-12-31',
    loadingType: 'bulk_manual',
    totalBlCbm: 22.5,
    namhwaTotalKrw: 0,
    importVatKrw: 0,
    inlandTransportKrw: 0,
    allocatedLogisticsAd1Krw: 1900000,
    isProvisional: true,
    itemCount: 1,
    status: 'pending_review',
    notes: null,
    pendingCount: 1,
    confirmedCount: 0,
    heldCount: 0,
    spikeCount: 0,
    dropCount: 1,
    newProductCount: 0,
    noPalletSavingsCount: 1,
    normalCount: 0,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:00:00Z',
  },
]

const sampleSummary: CostImportGlobalSummary = {
  batchCount: 2,
  totalItems: 3,
  pendingCount: 3,
  confirmedCount: 0,
  heldCount: 0,
  spikeCount: 1,
  dropCount: 1,
  newProductCount: 1,
  noPalletSavingsCount: 1,
  normalCount: 0,
  multiBatchSkuCount: 1,
}

const sampleItems: CostImportBatchItemView[] = [
  {
    id: 'item-spike',
    batchId: 'batch-1',
    batchCode: '261202-위해',
    batchTitle: '12/08 입고리스트 - 261202-위해 (파레트)',
    arrivalDate: '2026-12-08',
    loadingType: 'pallet',
    isProvisional: false,
    lineNo: 1,
    productId: 'prod-1',
    boxNo: '17',
    boxCount: 1,
    palletTag: 'PLT-3',
    sku: '100484-0003',
    productName: '클래식 원목 선반',
    optionName: '오크 대',
    quantity: 20,
    warehouseType: '중국창고',
    location: '(F1-C-2-1)',
    weightKg: 11,
    rawCbm: 0.0468,
    allocatedCbm: 0.0552,
    exchangeRate: 210,
    unitPriceCny: 13,
    unitPriceKrw: 2730,
    cnShippingUnitCny: 0,
    cnShippingUnitKrw: 0,
    krLogisticsTotalKrw: 7240,
    krLogisticsUnitKrw: 362,
    calculatedUnitCostKrw: 3092,
    previousUnitCostKrw: 2600,
    diffKrw: 492,
    diffPct: 18.92,
    anomalyFlags: ['cost_spike_10pct'],
    anomalyNote: '국내 통관·물류배부 개당 ₩362 반영(물류비중 11.7%)',
    priceSource: '발주서 주문번호 매칭',
    confirmStatus: 'pending',
    confirmedAt: null,
    confirmedBy: null,
    appliedMasterCostBeforeKrw: null,
    skuBatchCount: 2,
    skuOccurrenceCount: 2,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:00:00Z',
  },
  {
    id: 'item-new',
    batchId: 'batch-1',
    batchCode: '261202-위해',
    batchTitle: '12/08 입고리스트 - 261202-위해 (파레트)',
    arrivalDate: '2026-12-08',
    loadingType: 'pallet',
    isProvisional: false,
    lineNo: 2,
    productId: null,
    boxNo: '121',
    boxCount: 1,
    palletTag: 'PLT-1',
    sku: '112509-0004',
    productName: '맨틱 애플워치 스트랩',
    optionName: '실버',
    quantity: 20,
    warehouseType: '중국창고',
    location: null,
    weightKg: 0.67,
    rawCbm: 0.00084,
    allocatedCbm: 0.00099,
    exchangeRate: 210,
    unitPriceCny: 6.9,
    unitPriceKrw: 1449,
    cnShippingUnitCny: 0.25,
    cnShippingUnitKrw: 52,
    krLogisticsTotalKrw: 143,
    krLogisticsUnitKrw: 7,
    calculatedUnitCostKrw: 1509,
    previousUnitCostKrw: null,
    diffKrw: null,
    diffPct: null,
    anomalyFlags: ['new_product_no_prev_cost'],
    anomalyNote: '신상(기존 마스터 원가 없음)',
    priceSource: '품목등록 마스터 단가',
    confirmStatus: 'pending',
    confirmedAt: null,
    confirmedBy: null,
    appliedMasterCostBeforeKrw: null,
    skuBatchCount: 1,
    skuOccurrenceCount: 1,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:00:00Z',
  },
  {
    id: 'item-drop',
    batchId: 'batch-2',
    batchCode: '261228-위해',
    batchTitle: '12/31 입고리스트 - 261228-위해 (무파레트(벌크))',
    arrivalDate: '2026-12-31',
    loadingType: 'bulk_manual',
    isProvisional: true,
    lineNo: 1,
    productId: 'prod-1',
    boxNo: '1-5',
    boxCount: 5,
    palletTag: '무파레트(BOX)',
    sku: '100484-0003',
    productName: '클래식 원목 선반',
    optionName: '오크 대',
    quantity: 50,
    warehouseType: '대량',
    location: '(F1-C-2-1)',
    weightKg: 25,
    rawCbm: 0.1,
    allocatedCbm: 0.1001,
    exchangeRate: 210,
    unitPriceCny: 11,
    unitPriceKrw: 2310,
    cnShippingUnitCny: 0,
    cnShippingUnitKrw: 0,
    krLogisticsTotalKrw: 8000,
    krLogisticsUnitKrw: 160,
    calculatedUnitCostKrw: 2470,
    previousUnitCostKrw: 2900,
    diffKrw: -430,
    diffPct: -14.83,
    anomalyFlags: ['cost_drop_10pct', 'no_pallet_savings'],
    anomalyNote: '무파레트 적재·단가 절감',
    priceSource: '발주서 주문번호 매칭',
    confirmStatus: 'pending',
    confirmedAt: null,
    confirmedBy: null,
    appliedMasterCostBeforeKrw: null,
    skuBatchCount: 2,
    skuOccurrenceCount: 2,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:00:00Z',
  },
]

describe('CostBatchesReviewPanel UI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        message: '원가 확정 완료',
        batches: sampleBatches,
        summary: sampleSummary,
        items: sampleItems,
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders batch cards with provisional alert, filters anomalies, opens multi-batch SKU timeline, and posts confirm action', async () => {
    render(
      <CostBatchesReviewPanel
        initialBatches={sampleBatches}
        initialSummary={sampleSummary}
        initialItems={sampleItems}
        canEdit={true}
      />,
    )

    expect(screen.getByText('잠정 정산(남화 정산 전)')).toBeInTheDocument()
    expect(screen.getByText('급등 (+10% 이상)')).toBeInTheDocument()
    expect(screen.getByText('무파레트 절감 (-10%↓)')).toBeInTheDocument()
    expect(screen.getByText('신상 / 기존원가 없음')).toBeInTheDocument()

    // Filter to spike only
    fireEvent.click(screen.getByRole('button', { name: '급등 +10%↑' }))
    expect(screen.getAllByText('클래식 원목 선반')).toHaveLength(1)
    expect(screen.queryByText('맨틱 애플워치 스트랩')).not.toBeInTheDocument()

    // Open SKU multi-batch timeline modal
    fireEvent.click(screen.getByRole('button', { name: /복수입고 2회/ }))
    expect(screen.getByRole('dialog')).toHaveTextContent('회차별 입고원가 변동 타임라인')
    expect(screen.getByRole('dialog')).toHaveTextContent('261202-위해')
    expect(screen.getByRole('dialog')).toHaveTextContent('261228-위해')
    fireEvent.click(screen.getByRole('button', { name: '타임라인 닫기' }))

    // Click single row [확정]
    fireEvent.click(screen.getByRole('button', { name: '확정' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(fetchMock.mock.calls[0][0]).toBe('/api/costs/batches/confirm')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      action: 'confirm',
      itemIds: ['item-spike'],
    })
  })
})
