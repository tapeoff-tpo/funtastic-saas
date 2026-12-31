export const COST_IMPORT_LOADING_TYPES = ['pallet', 'bulk_manual', 'ssj_separate'] as const
export type CostImportLoadingType = (typeof COST_IMPORT_LOADING_TYPES)[number]

export const COST_IMPORT_BATCH_STATUSES = [
  'pending_review',
  'partially_confirmed',
  'confirmed',
] as const
export type CostImportBatchStatus = (typeof COST_IMPORT_BATCH_STATUSES)[number]

export const COST_IMPORT_CONFIRM_STATUSES = ['pending', 'confirmed', 'held'] as const
export type CostImportConfirmStatus = (typeof COST_IMPORT_CONFIRM_STATUSES)[number]

export const COST_IMPORT_LOADING_TYPE_LABELS: Record<CostImportLoadingType, string> = {
  pallet: '파레트',
  bulk_manual: '무파레트(벌크)',
  ssj_separate: '소량별도(SSJ)',
}

export const COST_IMPORT_BATCH_STATUS_LABELS: Record<CostImportBatchStatus, string> = {
  pending_review: '검토대기',
  partially_confirmed: '부분확정',
  confirmed: '전체확정',
}

export const COST_IMPORT_CONFIRM_STATUS_LABELS: Record<CostImportConfirmStatus, string> = {
  pending: '미확정',
  confirmed: '확정완료',
  held: '보류',
}

export interface CostImportBatchSummaryRow {
  id: string
  batchCode: string
  title: string
  arrivalDate: string | null
  loadingType: CostImportLoadingType
  totalBlCbm: number | null
  namhwaTotalKrw: number | null
  importVatKrw: number | null
  inlandTransportKrw: number | null
  allocatedLogisticsAd1Krw: number | null
  isProvisional: boolean
  itemCount: number
  status: CostImportBatchStatus
  notes: string | null
  pendingCount: number
  confirmedCount: number
  heldCount: number
  spikeCount: number
  dropCount: number
  newProductCount: number
  noPalletSavingsCount: number
  normalCount: number
  createdAt: string
  updatedAt: string
}

export interface CostImportGlobalSummary {
  batchCount: number
  totalItems: number
  pendingCount: number
  confirmedCount: number
  heldCount: number
  spikeCount: number
  dropCount: number
  newProductCount: number
  noPalletSavingsCount: number
  normalCount: number
  multiBatchSkuCount: number
}

export interface CostImportBatchItemView {
  id: string
  batchId: string
  batchCode: string
  batchTitle: string
  arrivalDate: string | null
  loadingType: CostImportLoadingType
  isProvisional: boolean
  lineNo: number
  productId: string | null
  boxNo: string | null
  boxCount: number | null
  palletTag: string | null
  sku: string
  productName: string
  optionName: string | null
  quantity: number
  warehouseType: string | null
  location: string | null
  weightKg: number | null
  rawCbm: number | null
  allocatedCbm: number | null
  exchangeRate: number | null
  unitPriceCny: number | null
  unitPriceKrw: number | null
  cnShippingUnitCny: number | null
  cnShippingUnitKrw: number | null
  krLogisticsTotalKrw: number | null
  krLogisticsUnitKrw: number | null
  calculatedUnitCostKrw: number
  previousUnitCostKrw: number | null
  diffKrw: number | null
  diffPct: number | null
  anomalyFlags: string[]
  anomalyNote: string | null
  priceSource: string | null
  confirmStatus: CostImportConfirmStatus
  confirmedAt: string | null
  confirmedBy: string | null
  appliedMasterCostBeforeKrw: number | null
  skuBatchCount: number
  skuOccurrenceCount: number
  createdAt: string
  updatedAt: string
}

export interface CostImportSkuTimelineEntry {
  itemId: string
  batchId: string
  batchCode: string
  batchTitle: string
  arrivalDate: string | null
  loadingType: CostImportLoadingType
  isProvisional: boolean
  lineNo: number
  boxNo: string | null
  palletTag: string | null
  sku: string
  productName: string
  optionName: string | null
  quantity: number
  allocatedCbm: number | null
  exchangeRate: number | null
  unitPriceCny: number | null
  unitPriceKrw: number | null
  cnShippingUnitKrw: number | null
  krLogisticsUnitKrw: number | null
  calculatedUnitCostKrw: number
  previousUnitCostKrw: number | null
  diffKrw: number | null
  diffPct: number | null
  anomalyFlags: string[]
  anomalyNote: string | null
  confirmStatus: CostImportConfirmStatus
  confirmedAt: string | null
  confirmedBy: string | null
}
