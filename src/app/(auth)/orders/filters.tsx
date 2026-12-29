'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useQueryStates, parseAsString, parseAsInteger, parseAsBoolean } from 'nuqs'
import { Check, ChevronDown, Gift, Search } from 'lucide-react'
import { ORDER_STATUS_LABELS, type OrderSearchField, type OrderStatus } from '@/lib/orders/types'
import { CARRIERS } from '@/lib/shipping/carrier-codes'

const MARKETPLACE_OPTIONS = [
  { value: 'naver', label: '네이버 스마트스토어' },
  { value: 'gmarket', label: 'G마켓' },
  { value: 'auction', label: '옥션' },
  { value: 'elevenst', label: '11번가' },
  { value: 'cafe24', label: 'Cafe24' },
  { value: 'kakao-gift', label: '카카오선물하기' },
  { value: 'kakao-store', label: '카카오쇼핑하기' },
]

const STATUS_OPTIONS: { value: '' | OrderStatus; label: string }[] = [
  { value: '', label: '전체 상태' },
  ...Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => ({
    value: value as OrderStatus,
    label,
  })),
]
const ORDER_STATUS_VALUES = STATUS_OPTIONS
  .map((option) => option.value)
  .filter((value): value is OrderStatus => value !== '')

const MAPPING_OPTIONS = [
  { value: 'all', label: '매핑 전체' },
  { value: 'mapped', label: '매핑됨' },
  { value: 'unmapped', label: '매핑안됨' },
]

const ORDER_SOURCE_OPTIONS = [
  { value: '', label: '전체 출처' },
  { value: 'saas', label: 'SaaS' },
  { value: 'sabangnet', label: '사방넷' },
]

const CARRIER_OPTIONS = [
  { value: '', label: '전체 택배사' },
  ...CARRIERS.map((carrier) => ({ value: carrier.code, label: carrier.koreanName })),
]

const SCAN_OPTIONS = [
  { value: '', label: '전체' },
  { value: 'scanned', label: '스캔함' },
  { value: 'unscanned', label: '미스캔' },
]
const SCAN_FILTER_STATUSES = new Set(['preparing', 'ready', 'shipped'])

const SCAN_RESULT_OPTIONS = [
  { value: '', label: '전체' },
  { value: 'ok', label: '정상' },
  { value: 'not_found', label: '비정상' },
  { value: 'duplicate', label: '중복' },
]

const SEARCH_FIELD_OPTIONS: Array<{ value: OrderSearchField; label: string }> = [
  { value: 'all', label: '전체검색' },
  { value: 'buyerName', label: '주문자명' },
  { value: 'recipientName', label: '수취인명' },
  { value: 'marketplaceOrderId', label: '쇼핑몰주문번호' },
  { value: 'internalNo', label: '내부주문번호' },
  { value: 'sku', label: '품번코드' },
  { value: 'marketplaceProductCode', label: '쇼핑몰상품코드' },
  { value: 'collectedProductName', label: '수집상품명' },
  { value: 'confirmedProductName', label: '확정상품명' },
  { value: 'recipientPhone', label: '수취인전화번호1' },
  { value: 'recipientPhone2', label: '수취인전화번호2' },
  { value: 'buyerPhone', label: '주문자전화번호1' },
  { value: 'buyerPhone2', label: '주문자전화번호2' },
  { value: 'trackingNumber', label: '송장번호' },
  { value: 'logisticsMessage', label: '물류메세지' },
]

const HANGUL_INITIALS = [
  'ㄱ',
  'ㄲ',
  'ㄴ',
  'ㄷ',
  'ㄸ',
  'ㄹ',
  'ㅁ',
  'ㅂ',
  'ㅃ',
  'ㅅ',
  'ㅆ',
  'ㅇ',
  'ㅈ',
  'ㅉ',
  'ㅊ',
  'ㅋ',
  'ㅌ',
  'ㅍ',
  'ㅎ',
] as const

function toSearchText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '')
}

function toHangulInitials(value: string): string {
  return Array.from(value).map((char) => {
    const code = char.charCodeAt(0) - 0xac00
    if (code < 0 || code > 11171) return char
    return HANGUL_INITIALS[Math.floor(code / 588)]
  }).join('')
}

function parseSelectedMarketplaces(value: string | null | undefined): string[] {
  if (!value) return []
  return Array.from(new Set(
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  ))
}

function MarketplaceMultiSelect({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: string; label: string }>
  value: string | null | undefined
  onChange: (value: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const selectableOptions = useMemo(() => options.filter((option) => option.value), [options])
  const selectedValues = useMemo(() => parseSelectedMarketplaces(value), [value])
  const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues])
  const selectedLabels = selectedValues.map((selectedValue) => (
    options.find((option) => option.value === selectedValue)?.label ?? selectedValue
  ))
  const label = selectedLabels.length === 0
    ? '전체 마켓'
    : selectedLabels.length === 1
      ? selectedLabels[0]
      : selectedLabels.join(', ')
  const filteredOptions = useMemo(() => {
    const keyword = toSearchText(query)
    if (!keyword) return selectableOptions
    return selectableOptions.filter((option) => (
      toSearchText(option.label).includes(keyword)
      || toSearchText(option.value).includes(keyword)
      || toSearchText(toHangulInitials(option.label)).includes(keyword)
    ))
  }, [selectableOptions, query])

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()

    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [open])

  const commitMarketplaces = useCallback((nextValues: string[]) => {
    onChange(nextValues.length > 0 ? nextValues.join(',') : null)
  }, [onChange])

  const toggleOption = useCallback((nextValue: string) => {
    const nextValues = selectedSet.has(nextValue)
      ? selectedValues.filter((selectedValue) => selectedValue !== nextValue)
      : [...selectedValues, nextValue]
    commitMarketplaces(nextValues)
  }, [commitMarketplaces, selectedSet, selectedValues])

  return (
    <div ref={rootRef} className="relative w-[220px]">
      <button
        id="filter-marketplace"
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="flex h-9 w-full items-center justify-between rounded-md border bg-background px-3 text-left text-sm hover:bg-muted/40"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="ml-2 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      {open && (
        <div className="absolute left-0 top-[calc(100%+4px)] z-50 w-[260px] rounded-md border bg-background shadow-lg">
          <div className="flex items-center gap-2 border-b px-2 py-2">
            <Search className="size-4 text-muted-foreground" aria-hidden="true" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setOpen(false)
              }}
              placeholder="마켓 검색"
              className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="max-h-64 overflow-y-auto py-1" role="listbox" aria-labelledby="filter-marketplace">
            <button
              type="button"
              onClick={() => commitMarketplaces([])}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
            >
              <span>전체 마켓</span>
              {selectedValues.length === 0 && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
            </button>
            <div className="my-1 border-t" />
            {filteredOptions.length > 0 ? (
              filteredOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => toggleOption(option.value)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                  role="option"
                  aria-selected={selectedSet.has(option.value)}
                >
                  <span className="truncate">{option.label}</span>
                  {selectedSet.has(option.value) && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
                </button>
              ))
            ) : (
              <div className="px-3 py-4 text-sm text-muted-foreground">검색 결과 없음</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function parseSelectedStatuses(value: string | null | undefined): OrderStatus[] {
  if (!value) return []
  const validStatuses = new Set<OrderStatus>(ORDER_STATUS_VALUES)
  return value
    .split(',')
    .map((status) => status.trim())
    .filter((status): status is OrderStatus => validStatuses.has(status as OrderStatus))
}

function StatusMultiSelect({
  value,
  onChange,
}: {
  value: string | null | undefined
  onChange: (value: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const selectedStatuses = parseSelectedStatuses(value)
  const selectedSet = new Set<OrderStatus>(selectedStatuses)
  const label = selectedStatuses.length === 0
    ? '전체 상태'
    : selectedStatuses.length === 1
      ? ORDER_STATUS_LABELS[selectedStatuses[0]]
      : `${selectedStatuses.map((status) => ORDER_STATUS_LABELS[status]).join(', ')}`

  useEffect(() => {
    if (!open) return

    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [open])

  const commitStatuses = (statuses: OrderStatus[]) => {
    onChange(statuses.length > 0 ? statuses.join(',') : null)
  }

  const toggleStatus = (status: OrderStatus) => {
    const next = selectedSet.has(status)
      ? selectedStatuses.filter((selected) => selected !== status)
      : [...selectedStatuses, status]
    commitStatuses(next)
  }

  return (
    <div ref={rootRef} className="relative w-[190px]">
      <button
        id="filter-status"
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="flex h-9 w-full items-center justify-between rounded-md border bg-background px-3 text-left text-sm hover:bg-muted/40"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="ml-2 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      {open && (
        <div className="absolute left-0 top-[calc(100%+4px)] z-50 w-[220px] rounded-md border bg-background py-1 shadow-lg">
          <button
            type="button"
            onClick={() => commitStatuses([])}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
          >
            <span>전체 상태</span>
            {selectedStatuses.length === 0 && <Check className="size-4 text-primary" aria-hidden="true" />}
          </button>
          <div className="my-1 border-t" />
          {ORDER_STATUS_VALUES.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => toggleStatus(status)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
              role="option"
              aria-selected={selectedSet.has(status)}
            >
              <span>{ORDER_STATUS_LABELS[status]}</span>
              {selectedSet.has(status) && <Check className="size-4 text-primary" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function OrderFilters({
  marketplaceOptions = [],
}: {
  marketplaceOptions?: Array<{ value: string; label: string }>
}) {
  const [isPending, startTransition] = useTransition()
  const mergedMarketplaceOptions = useMemo(() => {
    const options = new Map<string, string>()
    for (const option of MARKETPLACE_OPTIONS) options.set(option.value, option.label)
    for (const option of marketplaceOptions) options.set(option.value, option.label)
    return [
      { value: '', label: '전체 마켓' },
      ...Array.from(options, ([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, 'ko-KR')),
    ]
  }, [marketplaceOptions])

  const [filters, setFilters] = useQueryStates({
    status: parseAsString,
    mapping: parseAsString,
    scan: parseAsString,
    scanResult: parseAsString,
    orderSource: parseAsString,
    archive: parseAsString,
    carrier: parseAsString,
    marketplace: parseAsString,
    hasGift: parseAsBoolean,
    search: parseAsString,
    searchField: parseAsString,
    dateField: parseAsString,
    dateFrom: parseAsString,
    dateTo: parseAsString,
    datePreset: parseAsString,
    page: parseAsInteger.withDefault(1),
    pageSize: parseAsInteger.withDefault(25),
  }, { shallow: false })

  // Local draft state — filters are pushed to URL only on explicit search.
  const filterSignature = [
    filters.status,
    filters.mapping,
    filters.scan,
    filters.scanResult,
    filters.orderSource,
    filters.archive,
    filters.carrier,
    filters.marketplace,
    filters.hasGift,
    filters.search,
    filters.searchField,
    filters.dateField,
    filters.dateFrom,
    filters.dateTo,
    filters.datePreset,
    filters.page,
    filters.pageSize,
  ].join('|')
  const [draftFilters, setDraftFilters] = useState(filters)
  const [searchInput, setSearchInput] = useState(filters.search ?? '')
  const [draftSignature, setDraftSignature] = useState(filterSignature)

  if (draftSignature !== filterSignature) {
    setDraftSignature(filterSignature)
    setDraftFilters(filters)
    setSearchInput(filters.search ?? '')
  }

  const selectedStatuses = useMemo(() => parseSelectedStatuses(draftFilters.status), [draftFilters.status])
  const isNewTab = selectedStatuses.length === 1 && selectedStatuses[0] === 'new'
  const isConfirmedTab = selectedStatuses.length === 1 && selectedStatuses[0] === 'confirmed'
  const showMappingFilter = isNewTab || isConfirmedTab
  const showScanFilter = selectedStatuses.length > 0 && selectedStatuses.every((status) => SCAN_FILTER_STATUSES.has(status))
  const formatDateInput = useCallback((date: Date) => {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }, [])

  const updateDraftFilter = useCallback((updates: Partial<typeof filters>) => {
    setDraftFilters((current) => ({ ...current, ...updates, page: 1 }))
  }, [])

  const applyFilters = useCallback(() => {
    const trimmed = searchInput.trim()
    startTransition(() => {
      void setFilters({
        ...draftFilters,
        search: trimmed || null,
        page: 1,
      })
    })
  }, [draftFilters, searchInput, setFilters])

  const handleReset = useCallback(() => {
    const resetFilters = {
      status: null,
      mapping: null,
      scan: null,
      scanResult: null,
      orderSource: null,
      archive: null,
      carrier: null,
      marketplace: null,
      hasGift: null,
      search: null,
      searchField: null,
      dateField: null,
      dateFrom: null,
      dateTo: null,
      datePreset: null,
      page: 1,
      pageSize: filters.pageSize,
    }
    setSearchInput('')
    setDraftFilters(resetFilters)
    startTransition(() => {
      void setFilters(resetFilters)
    })
  }, [filters.pageSize, setFilters])

  const setToday = useCallback(() => {
    const today = formatDateInput(new Date())
    updateDraftFilter({ dateFrom: today, dateTo: today, datePreset: null })
  }, [formatDateInput, updateDraftFilter])

  const setRecent7Days = useCallback(() => {
    const end = new Date()
    const start = new Date()
    start.setDate(start.getDate() - 6)
    updateDraftFilter({
      dateFrom: formatDateInput(start),
      dateTo: formatDateInput(end),
      datePreset: null,
    })
  }, [formatDateInput, updateDraftFilter])

  const setAllDates = useCallback(() => {
    updateDraftFilter({ dateFrom: null, dateTo: null, datePreset: 'all' })
  }, [updateDraftFilter])

  const setRecent30Days = useCallback(() => {
    const end = new Date()
    const start = new Date()
    start.setDate(start.getDate() - 29)
    updateDraftFilter({
      dateFrom: formatDateInput(start),
      dateTo: formatDateInput(end),
      datePreset: null,
    })
  }, [formatDateInput, updateDraftFilter])

  const setCurrentMonth = useCallback(() => {
    const end = new Date()
    const start = new Date(end.getFullYear(), end.getMonth(), 1)
    updateDraftFilter({
      dateFrom: formatDateInput(start),
      dateTo: formatDateInput(end),
      datePreset: null,
    })
  }, [formatDateInput, updateDraftFilter])

  const setRecent2Months = useCallback(() => {
    const end = new Date()
    const start = new Date()
    start.setMonth(start.getMonth() - 2)
    updateDraftFilter({
      dateFrom: formatDateInput(start),
      dateTo: formatDateInput(end),
      datePreset: null,
    })
  }, [formatDateInput, updateDraftFilter])

  return (
    <div className="flex flex-wrap items-end gap-3">
      {/* Marketplace */}
      <div className="flex flex-col gap-1">
        <label htmlFor="filter-marketplace" className="text-xs font-medium text-muted-foreground">
          마켓플레이스
        </label>
        <MarketplaceMultiSelect
          options={mergedMarketplaceOptions}
          value={draftFilters.marketplace}
          onChange={(nextValue) => updateDraftFilter({ marketplace: nextValue })}
        />
      </div>

      {/* Status */}
      <div className="flex flex-col gap-1">
        <label htmlFor="filter-status" className="text-xs font-medium text-muted-foreground">
          주문 상태
        </label>
        <StatusMultiSelect
          value={draftFilters.status}
          onChange={(nextStatus) => {
            const nextStatuses = parseSelectedStatuses(nextStatus)
            const nextShowsMapping = nextStatuses.length === 1 && (nextStatuses[0] === 'new' || nextStatuses[0] === 'confirmed')
            updateDraftFilter({
              status: nextStatus,
              mapping: nextShowsMapping ? draftFilters.mapping : null,
              scan: nextStatuses.length > 0 && nextStatuses.every((status) => SCAN_FILTER_STATUSES.has(status)) ? draftFilters.scan : null,
              scanResult: nextStatuses.length > 0 && nextStatuses.every((status) => SCAN_FILTER_STATUSES.has(status)) ? draftFilters.scanResult : null,
            })
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="filter-order-source" className="text-xs font-medium text-muted-foreground">
          주문 출처
        </label>
        <select
          id="filter-order-source"
          value={draftFilters.orderSource ?? ''}
          onChange={(e) => updateDraftFilter({ orderSource: e.target.value || null })}
          className="rounded-md border px-3 py-1.5 text-sm"
        >
          {ORDER_SOURCE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="filter-carrier" className="text-xs font-medium text-muted-foreground">
          택배사
        </label>
        <select
          id="filter-carrier"
          value={draftFilters.carrier ?? ''}
          onChange={(e) => updateDraftFilter({ carrier: e.target.value || null })}
          className="rounded-md border px-3 py-1.5 text-sm"
        >
          {CARRIER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {showMappingFilter && (
        <div className="flex flex-col gap-1">
          <label htmlFor="filter-mapping" className="text-xs font-medium text-muted-foreground">
            매핑 상태
          </label>
          <select
            id="filter-mapping"
            value={draftFilters.mapping ?? 'all'}
            onChange={(e) => updateDraftFilter({ mapping: e.target.value })}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            {MAPPING_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {showScanFilter && (
        <div className="flex flex-col gap-1">
          <label htmlFor="filter-scan" className="text-xs font-medium text-muted-foreground">
            스캔 여부
          </label>
          <select
            id="filter-scan"
            value={draftFilters.scan ?? ''}
            onChange={(e) => updateDraftFilter({ scan: e.target.value || null })}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            {SCAN_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {showScanFilter && (
        <div className="flex flex-col gap-1">
          <label htmlFor="filter-scan-result" className="text-xs font-medium text-muted-foreground">
            스캔 결과
          </label>
          <select
            id="filter-scan-result"
            value={draftFilters.scanResult ?? ''}
            onChange={(e) => updateDraftFilter({ scanResult: e.target.value || null })}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            {SCAN_RESULT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Date range */}
      <div className="flex flex-col gap-1">
        <label htmlFor="filter-date-field" className="text-xs font-medium text-muted-foreground">
          기준일
        </label>
        <select
          id="filter-date-field"
          value={draftFilters.dateField ?? 'orderedAt'}
          onChange={(e) => updateDraftFilter({ dateField: e.target.value === 'orderedAt' ? null : e.target.value })}
          className="rounded-md border px-3 py-1.5 text-sm"
        >
          <option value="orderedAt">주문일자</option>
          <option value="collectedAt">수집일자</option>
          <option value="shippedAt">출고일자</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="filter-date-from" className="text-xs font-medium text-muted-foreground">
          시작일
        </label>
        <input
          id="filter-date-from"
          type="date"
          value={draftFilters.dateFrom ?? ''}
          onChange={(e) => updateDraftFilter({ dateFrom: e.target.value || null, datePreset: null })}
          className="rounded-md border px-3 py-1.5 text-sm"
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="filter-date-to" className="text-xs font-medium text-muted-foreground">
          종료일
        </label>
        <input
          id="filter-date-to"
          type="date"
          value={draftFilters.dateTo ?? ''}
          onChange={(e) => updateDraftFilter({ dateTo: e.target.value || null, datePreset: null })}
          className="rounded-md border px-3 py-1.5 text-sm"
        />
      </div>

      {/* Search — manual submit via Enter or button */}
      <div className="flex items-end gap-1">
        <button
          type="button"
          onClick={setAllDates}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          전체
        </button>
        <button
          type="button"
          onClick={setToday}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          오늘
        </button>
        <button
          type="button"
          onClick={setRecent7Days}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          최근 7일
        </button>
        <button
          type="button"
          onClick={setRecent30Days}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          30일
        </button>
        <button
          type="button"
          onClick={setCurrentMonth}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          당월
        </button>
        <button
          type="button"
          onClick={setRecent2Months}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          2개월
        </button>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="filter-search" className="text-xs font-medium text-muted-foreground">
          검색
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            applyFilters()
          }}
          className="flex items-center gap-1"
        >
          <select
            id="filter-search-field"
            value={draftFilters.searchField ?? 'all'}
            onChange={(e) => updateDraftFilter({ searchField: e.target.value === 'all' ? null : e.target.value })}
            className="rounded-md border px-3 py-1.5 text-sm"
            aria-label="검색종류"
          >
            {SEARCH_FIELD_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <textarea
            id="filter-search"
            placeholder="검색어 입력, 여러 건은 쉼표/줄바꿈"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                applyFilters()
              }
            }}
            rows={1}
            className="min-h-9 w-[260px] resize-y rounded-md border px-3 py-1.5 text-sm placeholder:text-muted-foreground"
          />
          <button
            type="submit"
            disabled={isPending}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {isPending ? '검색중...' : '검색'}
          </button>
        </form>
      </div>

      {/* Gift filter */}
      <label
        htmlFor="filter-has-gift"
        className={`inline-flex h-9 cursor-pointer select-none items-center gap-1.5 rounded-md border px-3 text-sm font-medium transition-colors ${
          draftFilters.hasGift
            ? 'border-rose-300 bg-rose-50 text-rose-800'
            : 'bg-background text-foreground hover:bg-muted/40'
        }`}
      >
        <input
          id="filter-has-gift"
          type="checkbox"
          checked={Boolean(draftFilters.hasGift)}
          onChange={(e) => {
            const nextHasGift = e.target.checked ? true : null
            const nextDraft = {
              ...draftFilters,
              hasGift: nextHasGift,
              page: 1,
            }
            setDraftFilters(nextDraft)
            const trimmed = searchInput.trim()
            startTransition(() => {
              void setFilters({
                ...nextDraft,
                search: trimmed || null,
                page: 1,
              })
            })
          }}
          className="h-3.5 w-3.5 rounded border-rose-300 accent-rose-600"
        />
        <Gift className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
        <span>사은품 포함 주문</span>
      </label>

      {/* Reset */}
      <button
        type="button"
        onClick={handleReset}
        className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
      >
        초기화
      </button>
    </div>
  )
}
