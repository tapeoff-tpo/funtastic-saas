'use client'

import { useCallback, useEffect, useState, useTransition } from 'react'
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  type RowSelectionState,
  useReactTable,
} from '@tanstack/react-table'
import { Dialog } from '@base-ui/react/dialog'
import { parseAsInteger, parseAsString, useQueryState, useQueryStates } from 'nuqs'
import { toast } from 'sonner'
import { AdjustStockDialog } from './adjust-stock-dialog'
import { BulkAdjustmentDialog } from './bulk-adjustment-dialog'
import { ExcelUploadDialog } from './excel-upload-dialog'
import { HistoryDialog } from './history-dialog'
import { Pagination } from '@/components/ui/pagination'
import { SyncedScrollContainer } from '@/components/ui/synced-scroll'
import { useColumnSizing } from '@/lib/hooks/use-column-sizing'
import { normalizeInventoryProductName } from '@/lib/inventory/product-name'
import { getInventoryPeriod, isHistoricalInventoryMonth } from '@/lib/inventory/period'

export interface InventoryRow {
  id: string
  sku: string
  productName: string
  optionName: string | null
  warehouseZone: string | null
  sectorCode: string | null
  availableStock: number
  oneWarehouseStock: number
  coupangWarehouseStock: number
  twoWarehouseStock: number
  primaryTotalStock: number
  currentMonthOutgoing: number
  threeMonthAverageOutgoing: number
  updatedAt: Date
}

interface InventoryTableProps {
  referenceMonth?: string
  snapshotAvailable?: boolean
  data: InventoryRow[]
  total: number
  page: number
  pageSize: number
  warehouseZones: string[]
  searched: boolean
  mode?: 'inventory' | 'adjustments'
  focusSku?: string
}

const columnHelper = createColumnHelper<InventoryRow>()

function formatNumber(value: number, maximumFractionDigits = 0) {
  return value.toLocaleString('ko-KR', { maximumFractionDigits })
}

function formatMobileInventoryProductName(productName: string, optionName: string | null) {
  const cleanedProductName = normalizeInventoryProductName(productName)
  const cleanedOptionName = optionName?.trim().replace(/^_+|_+$/g, '') ?? ''

  if (!cleanedOptionName || cleanedProductName.endsWith(`_${cleanedOptionName}`)) {
    return cleanedProductName
  }

  return cleanedProductName ? `${cleanedProductName}_${cleanedOptionName}` : cleanedOptionName
}

function StockBreakdownCell({ row }: { row: InventoryRow }) {
  const lowStock = row.availableStock <= 0
  return (
    <div className="grid w-full grid-cols-4 items-center text-center tabular-nums">
      <strong className={lowStock ? 'text-red-600' : ''}>{formatNumber(row.availableStock)}</strong>
      <span>{formatNumber(row.oneWarehouseStock)}</span>
      <span>{formatNumber(row.twoWarehouseStock)}</span>
      <span>{formatNumber(row.coupangWarehouseStock)}</span>
    </div>
  )
}

export function InventoryTable({
  referenceMonth,
  snapshotAvailable = true,
  data,
  total,
  page,
  pageSize,
  warehouseZones,
  searched,
  mode = 'inventory',
  focusSku,
}: InventoryTableProps) {
  const [adjustDialog, setAdjustDialog] = useState<{
    open: boolean
    mode: 'set' | 'adjust'
    inventoryId?: string
    sku?: string
    productName?: string
    currentStock?: number
    warehouseStocks?: Record<string, number>
  }>({ open: false, mode: 'set' })
  const [historyDialog, setHistoryDialog] = useState<{
    open: boolean
    inventoryId: string
    sku: string
  }>({ open: false, inventoryId: '', sku: '' })
  const [excelDialogOpen, setExcelDialogOpen] = useState(false)
  const [bulkAdjustmentOpen, setBulkAdjustmentOpen] = useState(false)
  const [mobileDetailRow, setMobileDetailRow] = useState<InventoryRow | null>(null)
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [handledFocusSku, setHandledFocusSku] = useState<string | null>(null)

  const [, setPage] = useQueryState('page', parseAsInteger.withDefault(1).withOptions({ shallow: false }))
  const [, setPageSize] = useQueryState('pageSize', parseAsInteger.withDefault(25).withOptions({ shallow: false }))
  const [filters, setFilters] = useQueryStates({
    search: parseAsString,
    productCode: parseAsString,
    optionCode: parseAsString,
    maxStock: parseAsInteger,
    sort: parseAsString,
    order: parseAsString,
    page: parseAsInteger.withDefault(1),
    warehouseZone: parseAsString,
    searched: parseAsString,
    year: parseAsInteger,
    month: parseAsInteger,
  }, { shallow: false })

  const [isPending, startTransition] = useTransition()
  const [searchInput, setSearchInput] = useState(filters.search ?? '')
  const [productCodeInput, setProductCodeInput] = useState(filters.productCode ?? '')
  const [optionCodeInput, setOptionCodeInput] = useState(filters.optionCode ?? '')
  const [maxStockInput, setMaxStockInput] = useState(filters.maxStock != null ? String(filters.maxStock) : '')

  useEffect(() => { setSearchInput(filters.search ?? '') }, [filters.search])
  useEffect(() => { setProductCodeInput(filters.productCode ?? '') }, [filters.productCode])
  useEffect(() => { setOptionCodeInput(filters.optionCode ?? '') }, [filters.optionCode])
  useEffect(() => {
    setMaxStockInput(filters.maxStock != null ? String(filters.maxStock) : '')
  }, [filters.maxStock])

  // 상품 등록 관리에서 넘어온 SKU는 검색 결과가 준비되는 즉시 이력까지 연다.
  useEffect(() => {
    if (!focusSku || handledFocusSku === focusSku || isHistoricalInventoryMonth(referenceMonth)) return
    const row = data.find((item) => item.sku === focusSku)
    if (!row) return
    setHandledFocusSku(focusSku)
    setHistoryDialog({ open: true, inventoryId: row.id, sku: row.sku })
  }, [data, focusSku, handledFocusSku, referenceMonth])

  const currentPeriod = getInventoryPeriod()
  const appliedPeriod = referenceMonth ?? currentPeriod.key
  const historical = isHistoricalInventoryMonth(appliedPeriod)
  const stockLabel = historical ? `${appliedPeriod} 월말재고` : '현재고(실시간)'
  const [dlYear, setDlYear] = useState(Number(appliedPeriod.slice(0, 4)))
  const [dlMonth, setDlMonth] = useState(Number(appliedPeriod.slice(5, 7)))
  const yearOptions = Array.from(new Set([currentPeriod.year - 2, currentPeriod.year - 1, currentPeriod.year, dlYear])).sort()
  useEffect(() => {
    setDlYear(Number(appliedPeriod.slice(0, 4)))
    setDlMonth(Number(appliedPeriod.slice(5, 7)))
    setRowSelection({})
    setMobileDetailRow(null)
  }, [appliedPeriod])

  const submitSearch = useCallback(() => {
    const maxStock = maxStockInput.trim() === '' ? null : Number(maxStockInput)
    if (maxStock !== null && (!Number.isFinite(maxStock) || maxStock < 0)) {
      toast.error('재고수량은 0 이상의 숫자만 입력 가능합니다')
      return
    }
    startTransition(() => {
      void setFilters({
        search: searchInput.trim() || null,
        productCode: productCodeInput.trim() || null,
        optionCode: optionCodeInput.trim() || null,
        maxStock,
        page: 1,
        searched: '1',
        year: dlYear,
        month: dlMonth,
      })
    })
  }, [dlMonth, dlYear, maxStockInput, optionCodeInput, productCodeInput, searchInput, setFilters])

  const handleResetFilters = useCallback(() => {
    setSearchInput('')
    setProductCodeInput('')
    setOptionCodeInput('')
    setMaxStockInput('')
    void setFilters({
      search: null,
      productCode: null,
      optionCode: null,
      maxStock: null,
      warehouseZone: null,
      page: 1,
      searched: null,
    })
  }, [setFilters])

  const handleSort = useCallback((columnId: string) => {
    const currentSort = filters.sort
    const currentOrder = filters.order
    let newOrder: string | null = 'asc'
    if (currentSort === columnId) {
      if (currentOrder === 'asc') newOrder = 'desc'
      else if (currentOrder === 'desc') newOrder = null
    }
    void setFilters({
      sort: newOrder ? columnId : null,
      order: newOrder,
      page: 1,
    })
  }, [filters.order, filters.sort, setFilters])

  const getSortIndicator = (columnId: string) => {
    if (filters.sort !== columnId) return ''
    return filters.order === 'asc' ? ' ↑' : ' ↓'
  }

  const downloadExcel = useCallback((selectedOnly: boolean) => {
    const params = new URLSearchParams({ year: String(dlYear), month: String(dlMonth) })
    if (selectedOnly) {
      const skus = Object.keys(rowSelection)
        .filter((key) => rowSelection[key])
        .map((key) => data[Number(key)]?.sku)
        .filter(Boolean)
      if (skus.length === 0) return
      params.set('skus', skus.join(','))
    }
    const link = document.createElement('a')
    link.href = `/api/inventory/export?${params}`
    link.click()
  }, [data, dlMonth, dlYear, rowSelection])

  const selectedCount = Object.values(rowSelection).filter(Boolean).length
  const hasFilters = Boolean(
    filters.search
      || filters.productCode
      || filters.optionCode
      || filters.maxStock != null
      || filters.warehouseZone,
  )

  const columns = [
    columnHelper.display({
      id: 'select',
      size: 32,
      header: ({ table }) => (
        <input
          type="checkbox"
          className="h-3 w-3"
          checked={table.getIsAllPageRowsSelected()}
          ref={(element) => { if (element) element.indeterminate = table.getIsSomePageRowsSelected() }}
          onChange={table.getToggleAllPageRowsSelectedHandler()}
        />
      ),
      cell: ({ row }) => (
        <input
          type="checkbox"
          className="h-3 w-3"
          checked={row.getIsSelected()}
          onChange={row.getToggleSelectedHandler()}
        />
      ),
    }),
    columnHelper.display({
      id: 'rowNum',
      size: 44,
      header: 'No.',
      cell: (info) => (
        <span className="text-xs text-muted-foreground">
          {(page - 1) * pageSize + info.row.index + 1}
        </span>
      ),
    }),
    columnHelper.accessor('sku', {
      size: 120,
      header: () => (
        <button type="button" onClick={() => handleSort('sku')} className="hover:text-foreground">
          상품코드{getSortIndicator('sku')}
        </button>
      ),
      cell: (info) => <span data-no-translate className="font-mono text-xs">{info.getValue()}</span>,
    }),
    columnHelper.accessor('productName', {
      size: 260,
      header: () => (
        <button type="button" onClick={() => handleSort('productName')} className="hover:text-foreground">
          상품명{getSortIndicator('productName')}
        </button>
      ),
      cell: (info) => {
        const productName = normalizeInventoryProductName(info.getValue())
        return <span data-no-translate className="block truncate" title={productName}>{productName}</span>
      },
    }),
    columnHelper.accessor('optionName', {
      size: 180,
      header: '옵션명',
      cell: (info) => {
        const optionName = info.getValue()
        return optionName ? <span data-no-translate>{optionName}</span> : '-'
      },
    }),
    columnHelper.display({
      id: 'availableStock',
      size: 360,
      header: () => (
        <button type="button" onClick={() => handleSort('availableStock')} className="w-full hover:text-foreground">
          <span className="block pb-0.5">{stockLabel}{getSortIndicator('availableStock')}</span>
          <span className="grid grid-cols-4 font-normal">
            <span>합계</span>
            <span>1창고</span>
            <span>2창고</span>
            <span>쿠팡</span>
          </span>
        </button>
      ),
      cell: (info) => <StockBreakdownCell row={info.row.original} />,
    }),
    columnHelper.accessor('currentMonthOutgoing', {
      size: 110,
      header: `${appliedPeriod} 출고수량`,
      cell: (info) => <span className="tabular-nums">{formatNumber(info.getValue())}</span>,
    }),
    columnHelper.accessor('threeMonthAverageOutgoing', {
      size: 130,
      header: '3개월평균출고수량',
      cell: (info) => <span className="tabular-nums">{formatNumber(info.getValue(), 1)}</span>,
    }),
    columnHelper.accessor('sectorCode', {
      size: 180,
      header: () => (
        <button type="button" onClick={() => handleSort('sectorCode')} className="hover:text-foreground">
          로케이션{getSortIndicator('sectorCode')}
        </button>
      ),
      cell: (info) => info.getValue() || '-',
    }),
    columnHelper.accessor('updatedAt', {
      size: 110,
      header: () => (
        <button type="button" onClick={() => handleSort('updatedAt')} className="hover:text-foreground">
          {historical ? '재고기준일' : '최종수정날짜'}{getSortIndicator('updatedAt')}
        </button>
      ),
      cell: (info) => new Date(info.getValue()).toLocaleDateString('ko-KR'),
    }),
    columnHelper.display({
      id: 'actions',
      size: 120,
      header: '작업',
      cell: (info) => {
        const row = info.row.original
        return (
          <div className="flex items-center justify-center gap-1">
            <button
              type="button"
              onClick={() => setAdjustDialog({
                open: true,
                mode: 'adjust',
                inventoryId: row.id,
                sku: row.sku,
                productName: row.productName,
                currentStock: row.oneWarehouseStock,
                warehouseStocks: {
                  '1창고': row.oneWarehouseStock,
                  '2창고': row.twoWarehouseStock,
                  '쿠팡': row.coupangWarehouseStock,
                },
              })}
              className="rounded border px-2 py-1 text-xs hover:bg-muted"
            >
              조정
            </button>
            <button
              type="button"
              onClick={() => setHistoryDialog({ open: true, inventoryId: row.id, sku: row.sku })}
              className="rounded border px-2 py-1 text-xs hover:bg-muted"
            >
              이력
            </button>
          </div>
        )
      },
    }),
  ]

  const visibleColumns = historical ? columns.filter((column) => column.id !== 'actions') : columns
  const pageCount = Math.ceil(total / pageSize)
  const [columnSizing, setColumnSizing] = useColumnSizing('inventory-table-v3')
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns: visibleColumns,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    enableRowSelection: true,
    columnResizeMode: 'onChange',
    pageCount,
    state: {
      pagination: { pageIndex: page - 1, pageSize },
      rowSelection,
      columnSizing,
    },
    onRowSelectionChange: setRowSelection,
    onColumnSizingChange: setColumnSizing,
  })

  return (
    <div className="space-y-2">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const activeElement = document.activeElement
          if (activeElement instanceof HTMLElement && event.currentTarget.contains(activeElement)) {
            activeElement.blur()
          }
          submitSearch()
        }}
        className="rounded-md border bg-muted/30 p-2"
      >
        <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center md:gap-x-3 md:gap-y-1.5">
          <div className="flex min-w-0 items-center gap-1 text-xs">
            <span className="shrink-0 text-muted-foreground">조회 월</span>
            <select aria-label="조회 연도" value={dlYear} onChange={(event) => setDlYear(Number(event.target.value))} className="shrink-0 rounded border px-1.5 py-1 text-xs">
              {yearOptions.map((year) => <option key={year} value={year}>{year}년</option>)}
            </select>
            <select aria-label="조회 월" value={dlMonth} onChange={(event) => setDlMonth(Number(event.target.value))} className="shrink-0 rounded border px-1.5 py-1 text-xs">
              {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
                <option key={month} value={month}>{month}월</option>
              ))}
            </select>
          </div>
          <label className="flex min-w-0 items-center gap-1 text-xs">
            <span className="text-muted-foreground">창고</span>
            <select
              value={filters.warehouseZone ?? ''}
              onChange={(event) => void setFilters({ warehouseZone: event.target.value || null, page: 1, searched: '1' })}
              className="min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-base md:w-auto md:flex-none md:text-xs"
            >
              <option value="">전체</option>
              {warehouseZones.map((zone) => (
                <option key={zone} value={zone}>{zone}</option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-1 text-xs">
            <span className="text-muted-foreground">상품명</span>
            <input
              type="text"
              placeholder="상품명 검색"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              className="min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-base placeholder:text-muted-foreground md:w-[180px] md:flex-none md:text-xs"
            />
          </label>
          <label className="flex min-w-0 items-center gap-1 text-xs">
            <span className="shrink-0 text-muted-foreground">상품코드</span>
            <input
              type="text"
              placeholder="상품코드 검색"
              value={productCodeInput}
              onChange={(event) => setProductCodeInput(event.target.value)}
              className="min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-base font-mono placeholder:font-sans placeholder:text-muted-foreground md:w-[140px] md:flex-none md:text-xs"
            />
          </label>
          <label className="flex min-w-0 items-center gap-1 text-xs">
            <span className="shrink-0 text-muted-foreground">옵션명</span>
            <input
              type="text"
              placeholder="옵션/SKU"
              value={optionCodeInput}
              onChange={(event) => setOptionCodeInput(event.target.value)}
              className="min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-base font-mono placeholder:font-sans placeholder:text-muted-foreground md:w-[140px] md:flex-none md:text-xs"
            />
          </label>
          <label className="flex min-w-0 items-center gap-1 text-xs">
            <span className="shrink-0 text-muted-foreground">현재고</span>
            <input
              type="number"
              min={0}
              inputMode="numeric"
              placeholder="N"
              value={maxStockInput}
              onChange={(event) => setMaxStockInput(event.target.value)}
              className="w-[52px] shrink-0 rounded-md border bg-white px-2 py-1 text-base placeholder:text-muted-foreground md:w-[70px] md:text-xs"
            />
            <span className="shrink-0 whitespace-nowrap text-muted-foreground">개 이하</span>
          </label>
          <div className="flex items-center justify-end gap-1 md:ml-auto">
            <button
              type="submit"
              disabled={isPending}
              className="shrink-0 whitespace-nowrap rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {isPending ? '검색중...' : '검색'}
            </button>
            {hasFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="shrink-0 whitespace-nowrap rounded-md border border-dashed px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
              >
                초기화
              </button>
            )}
          </div>
        </div>
      </form>

      <div className="border-y bg-muted/10 py-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 lg:flex-1">
            {searched && (
              <>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground lg:hidden">
                  <label className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                    <span>페이지당</span>
                    <select
                      value={pageSize}
                      onChange={(event) => {
                        void setPageSize(Number(event.target.value))
                        void setPage(1)
                      }}
                      className="rounded border bg-white px-1.5 py-1 text-xs"
                    >
                      {[25, 50, 100, 200, 500, 1000].map((size) => (
                        <option key={size} value={size}>{size}</option>
                      ))}
                    </select>
                    <span>건</span>
                  </label>
                  <span className="whitespace-nowrap">총 {formatNumber(total)}건</span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 lg:hidden">
                  <button
                    type="button"
                    onClick={() => void setPage(Math.max(1, page - 1))}
                    disabled={page <= 1}
                    className="rounded border px-2.5 py-1 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    이전
                  </button>
                  <span className="whitespace-nowrap text-xs text-muted-foreground">
                    {page} / {Math.max(1, pageCount)} 페이지
                  </span>
                  <button
                    type="button"
                    onClick={() => void setPage(Math.min(Math.max(1, pageCount), page + 1))}
                    disabled={page >= Math.max(1, pageCount)}
                    className="rounded border px-2.5 py-1 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    다음
                  </button>
                </div>
                <div className="hidden lg:block">
                  <Pagination
                    page={page}
                    pageSize={pageSize}
                    total={total}
                    onPageChange={(nextPage) => void setPage(nextPage)}
                    onPageSizeChange={(nextPageSize) => void setPageSize(nextPageSize)}
                  />
                </div>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 lg:flex-nowrap">
          <button type="button" onClick={() => downloadExcel(true)} disabled={selectedCount === 0} className="hidden whitespace-nowrap rounded-md border px-3 py-1 text-xs font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 md:inline-flex">
            선택 다운({selectedCount})
          </button>
          <button type="button" onClick={() => downloadExcel(false)} className="shrink-0 whitespace-nowrap rounded-md border px-3 py-1 text-xs font-medium hover:bg-muted">
            일괄 다운
          </button>
          {mode === 'inventory' && !historical && (
            <button type="button" onClick={() => setExcelDialogOpen(true)} className="shrink-0 whitespace-nowrap rounded-md border px-3 py-1 text-xs font-medium hover:bg-muted">
              엑셀 업로드
            </button>
          )}
          {historical ? null : mode === 'adjustments' ? (
            <>
              <a href="/api/inventory/adjustments/template" className="shrink-0 whitespace-nowrap rounded-md border px-3 py-1 text-xs font-medium hover:bg-muted">
                엑셀양식 다운로드
              </a>
              <button type="button" onClick={() => setBulkAdjustmentOpen(true)} className="shrink-0 whitespace-nowrap rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                대량등록
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setAdjustDialog({ open: true, mode: 'set' })} className="shrink-0 whitespace-nowrap rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90">
              재고 등록
            </button>
          )}
          </div>
        </div>
      </div>

      {!searched ? (
        <div className="rounded-lg border border-dashed py-16 text-center text-sm text-muted-foreground">
          검색 조건을 입력하고 <span className="font-medium text-foreground">검색</span> 버튼을 눌러주세요.
        </div>
      ) : (
        <>
          <div className="space-y-1 md:hidden">
            {data.length === 0 ? (
              <div className="rounded-lg border border-dashed py-16 text-center text-sm text-muted-foreground">
                {historical && !snapshotAvailable ? `${appliedPeriod} 월말 재고 자료가 등록되지 않았습니다.` : '재고 항목이 없습니다.'}
              </div>
            ) : (
              data.map((row) => {
                const mobileProductName = formatMobileInventoryProductName(row.productName, row.optionName)

                return (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => setMobileDetailRow(row)}
                    className="flex w-full items-center gap-3 rounded-md border bg-white px-3 py-3 text-left shadow-sm transition-colors hover:bg-muted/50 active:bg-muted"
                    aria-label={`${mobileProductName} 상세 보기`}
                  >
                    <span data-no-translate className="shrink-0 font-mono text-xs text-muted-foreground">{row.sku}</span>
                    <span data-no-translate className="min-w-0 flex-1 truncate text-sm font-medium">{mobileProductName}</span>
                    <span aria-hidden="true" className="text-muted-foreground">›</span>
                  </button>
                )
              })
            )}
          </div>

          <div className="hidden md:block">
            <SyncedScrollContainer>
              <table className="w-full text-xs" style={{ minWidth: table.getTotalSize() }}>
                <thead className="sticky top-0 z-[1] bg-muted/50">
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr key={headerGroup.id} className="border-b">
                      {headerGroup.headers.map((header) => (
                        <th key={header.id} style={{ width: header.getSize() }} className="relative whitespace-nowrap px-2 py-1.5 text-center font-medium text-muted-foreground">
                          {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                          {header.column.getCanResize() && (
                            <div
                              onMouseDown={header.getResizeHandler()}
                              onTouchStart={header.getResizeHandler()}
                              onClick={(event) => event.stopPropagation()}
                              className={`absolute right-0 top-0 h-full w-1 cursor-col-resize select-none touch-none bg-transparent hover:bg-blue-400 ${header.column.getIsResizing() ? 'bg-blue-500' : ''}`}
                              aria-label="컬럼 너비 조절"
                            />
                          )}
                        </th>
                      ))}
                    </tr>
                  ))}
                </thead>
                <tbody>
                  {table.getRowModel().rows.length === 0 ? (
                    <tr>
                      <td colSpan={visibleColumns.length} className="h-32 text-center text-muted-foreground">
                        {historical && !snapshotAvailable ? `${appliedPeriod} 월말 재고 자료가 등록되지 않았습니다.` : '재고 항목이 없습니다.'}
                      </td>
                    </tr>
                  ) : (
                    table.getRowModel().rows.map((row, index) => (
                      <tr key={row.id} className={`border-b transition-colors hover:bg-muted/50 ${index % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'}`}>
                        {row.getVisibleCells().map((cell) => (
                          <td key={cell.id} style={{ width: cell.column.getSize() }} className="overflow-hidden whitespace-nowrap px-2 py-1 text-center">
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </SyncedScrollContainer>
          </div>
        </>
      )}

      {mobileDetailRow && (
        <Dialog.Root open onOpenChange={(open) => { if (!open) setMobileDetailRow(null) }}>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
            <Dialog.Popup className="fixed inset-x-3 bottom-3 z-50 max-h-[85dvh] overflow-y-auto rounded-xl bg-white p-5 shadow-xl sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2">
              <Dialog.Description className="sr-only">선택한 재고 상품의 상세 정보</Dialog.Description>
              <div className="flex items-start justify-between gap-3 border-b pb-3">
                <div className="min-w-0">
                  <p data-no-translate className="font-mono text-xs text-muted-foreground">{mobileDetailRow.sku}</p>
                  <Dialog.Title data-no-translate className="mt-1 break-words text-base font-semibold">
                    {normalizeInventoryProductName(mobileDetailRow.productName)}
                  </Dialog.Title>
                </div>
                <Dialog.Close
                  render={(props) => (
                    <button
                      {...props}
                      type="button"
                      className="shrink-0 rounded-md p-1 text-lg leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
                      aria-label="닫기"
                    >
                      ×
                    </button>
                  )}
                />
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">옵션명</dt>
                  <dd data-no-translate className="mt-0.5 break-words">{mobileDetailRow.optionName || '-'}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">로케이션</dt>
                  <dd className="mt-0.5 break-words">{mobileDetailRow.sectorCode || '-'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{stockLabel} 합계</dt>
                  <dd className={`mt-0.5 font-semibold tabular-nums ${mobileDetailRow.availableStock <= 0 ? 'text-red-600' : ''}`}>
                    {formatNumber(mobileDetailRow.availableStock)}개
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">1창고 / 2창고 / 쿠팡</dt>
                  <dd className="mt-0.5 tabular-nums">
                    {formatNumber(mobileDetailRow.oneWarehouseStock)} / {formatNumber(mobileDetailRow.twoWarehouseStock)} / {formatNumber(mobileDetailRow.coupangWarehouseStock)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{appliedPeriod} 출고수량</dt>
                  <dd className="mt-0.5 tabular-nums">{formatNumber(mobileDetailRow.currentMonthOutgoing)}개</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">3개월 평균 출고수량</dt>
                  <dd className="mt-0.5 tabular-nums">{formatNumber(mobileDetailRow.threeMonthAverageOutgoing, 1)}개</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">{historical ? '재고기준일' : '최종수정날짜'}</dt>
                  <dd className="mt-0.5">{new Date(mobileDetailRow.updatedAt).toLocaleDateString('ko-KR')}</dd>
                </div>
              </dl>

              {!historical && <div className="mt-5 flex justify-end gap-2 border-t pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setMobileDetailRow(null)
                    setAdjustDialog({
                      open: true,
                      mode: 'adjust',
                      inventoryId: mobileDetailRow.id,
                      sku: mobileDetailRow.sku,
                      productName: mobileDetailRow.productName,
                      currentStock: mobileDetailRow.oneWarehouseStock,
                      warehouseStocks: {
                        '1창고': mobileDetailRow.oneWarehouseStock,
                        '2창고': mobileDetailRow.twoWarehouseStock,
                        '쿠팡': mobileDetailRow.coupangWarehouseStock,
                      },
                    })
                  }}
                  className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
                >
                  재고 조정
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileDetailRow(null)
                    setHistoryDialog({ open: true, inventoryId: mobileDetailRow.id, sku: mobileDetailRow.sku })
                  }}
                  className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  이력 보기
                </button>
              </div>}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      )}

      {adjustDialog.open && (
        <AdjustStockDialog
          mode={adjustDialog.mode}
          inventoryId={adjustDialog.inventoryId}
          sku={adjustDialog.sku}
          productName={adjustDialog.productName}
          currentStock={adjustDialog.currentStock}
          warehouseStocks={adjustDialog.warehouseStocks}
          warehouseZones={warehouseZones}
          onClose={() => setAdjustDialog({ open: false, mode: 'set' })}
        />
      )}
      {historyDialog.open && (
        <HistoryDialog
          inventoryId={historyDialog.inventoryId}
          sku={historyDialog.sku}
          onClose={() => setHistoryDialog({ open: false, inventoryId: '', sku: '' })}
        />
      )}
      {excelDialogOpen && <ExcelUploadDialog onClose={() => setExcelDialogOpen(false)} />}
      {bulkAdjustmentOpen && (
        <BulkAdjustmentDialog
          warehouseZones={warehouseZones}
          onClose={() => setBulkAdjustmentOpen(false)}
        />
      )}
    </div>
  )
}
