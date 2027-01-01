'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  PackageCheck,
  PackageX,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  TrendingUp,
  Warehouse,
  X,
} from 'lucide-react'
import {
  CLEARANCE_CHANNEL_FEE_PRESETS,
  calculateClearanceBundleSimulation,
  formatDeadStockActionPrescription,
  formatUnitCostSourceLabel,
  sortDeadStockRows,
  type ClearanceChannelPresetKey,
  type DeadStockSortKey,
} from '@/lib/analytics/product-intelligence-formulas'
import type {
  DeadStockFilter,
  DeadStockGrade,
  DeadStockRow,
  DeadStockSummary,
  DeadStockWarehouseScope,
  ProductIntelligenceResponse,
  SkuIntelligenceDetail,
} from '@/lib/analytics/product-intelligence-types'

type ActiveDeadGradeFilter = 'all_risk' | 'critical_90d' | 'warning_60d' | 'overstock_180d'

const wonFmt = new Intl.NumberFormat('ko-KR')

function formatWon(value: number): string {
  return `${wonFmt.format(Math.round(value))}원`
}

function formatCompactWon(value: number): string {
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs >= 100_000_000) return `${sign}${(abs / 100_000_000).toFixed(2)}억`
  if (abs >= 10_000) return `${sign}${Math.round(abs / 10_000).toLocaleString('ko-KR')}만`
  return formatWon(value)
}

function formatPct(ratio: number, digits = 1): string {
  return `${(ratio * 100).toFixed(digits)}%`
}

function normalizeGradeFilter(filter: DeadStockFilter): ActiveDeadGradeFilter {
  if (filter === 'critical_90d' || filter === 'warning_60d' || filter === 'overstock_180d') {
    return filter
  }
  return 'all_risk'
}

function getGradeDisplay(grade: DeadStockGrade): {
  shortLabel: string
  badgeClass: string
  dotClass: string
} {
  switch (grade) {
    case 'critical_90d':
      return {
        shortLabel: '3개월 무회전',
        badgeClass: 'border-rose-200 bg-rose-100 text-rose-800',
        dotClass: 'bg-rose-600',
      }
    case 'warning_60d':
      return {
        shortLabel: '2개월 무회전',
        badgeClass: 'border-amber-200 bg-amber-100 text-amber-900',
        dotClass: 'bg-amber-500',
      }
    case 'overstock_180d':
      return {
        shortLabel: '저회전 180일+',
        badgeClass: 'border-yellow-300 bg-yellow-100 text-yellow-900',
        dotClass: 'bg-yellow-500',
      }
    default:
      return {
        shortLabel: '정상 회전',
        badgeClass: 'border-slate-200 bg-slate-100 text-slate-700',
        dotClass: 'bg-slate-400',
      }
  }
}

function formatWarehouseDisplay(row: Pick<DeadStockRow, 'warehouseZones' | 'warehouseLocation'>): {
  primary: string
  secondary: string | null
} {
  const zones = row.warehouseZones.join(', ')
  const loc = row.warehouseLocation && row.warehouseLocation !== '미지정' ? row.warehouseLocation : ''
  if (zones && loc && loc !== zones) {
    return { primary: `${zones} (${loc})`, secondary: null }
  }
  if (loc) return { primary: loc, secondary: zones || null }
  if (zones) return { primary: zones, secondary: null }
  return { primary: '미지정', secondary: null }
}

function formatClearanceDisplay(row: Pick<DeadStockRow, 'estimatedClearanceDays' | 'estimatedClearanceMonths'>): {
  text: string
  isNoSale: boolean
} {
  if (row.estimatedClearanceDays === null || row.estimatedClearanceMonths === null) {
    return { text: '무회전(판매없음)', isNoSale: true }
  }
  return {
    text: `약 ${wonFmt.format(row.estimatedClearanceDays)}일 (${row.estimatedClearanceMonths}개월)`,
    isNoSale: false,
  }
}

function formatLastSaleDisplay(row: Pick<DeadStockRow, 'lastSoldDate' | 'lastSoldChannel' | 'daysSinceLastSale'>): {
  headline: string
  subline: string | null
  isNone: boolean
} {
  if (!row.lastSoldDate) {
    return {
      headline: '최근 1년 판매기록 없음',
      subline: null,
      isNone: true,
    }
  }
  const daysText =
    row.daysSinceLastSale !== null ? `${wonFmt.format(row.daysSinceLastSale)}일 전` : row.lastSoldDate
  const channelPart = row.lastSoldChannel ? ` · ${row.lastSoldChannel}` : ''
  return {
    headline: daysText,
    subline: `${row.lastSoldDate}${channelPart}`,
    isNone: false,
  }
}

function getPrescriptionStyle(code: DeadStockRow['prescriptionCode']): string {
  switch (code) {
    case 'b2b_bulk':
      return 'border-indigo-200 bg-indigo-50 text-indigo-800'
    case 'b2c_bundle':
      return 'border-pink-200 bg-pink-50 text-pink-800'
    case 'gift_conversion':
      return 'border-teal-200 bg-teal-50 text-teal-800'
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700'
  }
}

function getExclusionShortBadge(reason: string | null | undefined): string {
  const r = (reason ?? '').trim()
  if (r.includes('스튜디오') || r.includes('촬영')) return '스튜디오 소품'
  if (r.includes('브랜드')) return '브랜드 보호'
  return '쿠팡·비축'
}

export function DeadStockWorkspace({
  initialData,
  initialFilter = 'all_risk',
  initialSearch = '',
}: {
  initialData: ProductIntelligenceResponse
  initialFilter?: DeadStockFilter
  initialSearch?: string
}) {
  const [summary, setSummary] = useState<DeadStockSummary>(initialData.deadStockSummary)
  const [allRiskRows, setAllRiskRows] = useState<DeadStockRow[]>(initialData.deadStock)
  const [reserveExcludedRows, setReserveExcludedRows] = useState<DeadStockRow[]>(
    initialData.reserveExcludedDeadStock ?? [],
  )
  const [generatedAt, setGeneratedAt] = useState<string>(initialData.generatedAt)
  const [loading, setLoading] = useState(false)
  const [togglingSku, setTogglingSku] = useState<string | null>(null)
  const [statusToast, setStatusToast] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Filter, warehouse scope, view mode, sort & pagination state
  const [gradeFilter, setGradeFilter] = useState<ActiveDeadGradeFilter>(
    normalizeGradeFilter(initialFilter),
  )
  const [viewMode, setViewMode] = useState<'active' | 'reserve_excluded'>('active')
  const [warehouseScope, setWarehouseScope] = useState<DeadStockWarehouseScope>(
    initialData.deadStockSummary.warehouseScope ?? 'general_only',
  )
  const [excludeRecentArrivals, setExcludeRecentArrivals] = useState<boolean>(
    initialData.deadStockSummary.excludeRecentArrivals,
  )
  const [zoneFilter, setZoneFilter] = useState<string>('all')
  const [search, setSearch] = useState<string>(initialSearch)
  const [sortKey, setSortKey] = useState<DeadStockSortKey>('capital')
  const [page, setPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<number>(50)

  // Detail Drawer / Mobile Fullscreen Sheet state
  const [selectedRow, setSelectedRow] = useState<DeadStockRow | null>(null)
  const [drawerDetail, setDrawerDetail] = useState<SkuIntelligenceDetail | null>(null)
  const [drawerLoading, setDrawerLoading] = useState<boolean>(false)

  const fetchDeadStock = useCallback(
    async (overrides?: {
      excludeRecentArrivals?: boolean
      warehouseScope?: DeadStockWarehouseScope
    }) => {
      const nextExcludeRecent = overrides?.excludeRecentArrivals ?? excludeRecentArrivals
      const nextScope = overrides?.warehouseScope ?? warehouseScope
      setLoading(true)
      setErrorMsg(null)
      try {
        const qs = new URLSearchParams({
          section: 'dead_stock',
          deadStockFilter: 'all_risk',
          excludeRecentArrivals: nextExcludeRecent ? '1' : '0',
          warehouseScope: nextScope,
          includeReserveExcluded: '0',
          limit: '5000',
        })
        const res = await fetch(`/api/analytics/product-intelligence?${qs.toString()}`, {
          cache: 'no-store',
        })
        const json = await res.json()
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error ?? '악성재고 데이터를 불러오지 못했습니다.')
        }
        const nextSummary = json.deadStockSummary as DeadStockSummary
        const nextRows = json.deadStock as DeadStockRow[]
        const nextExcluded = (json.reserveExcludedDeadStock ?? []) as DeadStockRow[]
        setSummary(nextSummary)
        setAllRiskRows(nextRows)
        setReserveExcludedRows(nextExcluded)
        setGeneratedAt(json.generatedAt as string)
        setSelectedRow((current) => {
          if (!current) return null
          return (
            nextRows.find((r) => r.sku === current.sku) ??
            nextExcluded.find((r) => r.sku === current.sku) ??
            null
          )
        })
        setPage(1)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '알 수 없는 오류가 발생했습니다.')
      } finally {
        setLoading(false)
      }
    },
    [excludeRecentArrivals, warehouseScope],
  )

  const handleToggleReserveExclusion = useCallback(
    async (row: DeadStockRow, nextExcluded: boolean) => {
      setTogglingSku(row.sku)
      setErrorMsg(null)
      setStatusToast(null)
      try {
        const res = await fetch('/api/analytics/dead-stock/reserve-exclusions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sku: row.sku,
            excluded: nextExcluded,
            reason: nextExcluded ? '쿠팡·전용 비축재고' : undefined,
          }),
        })
        const json = await res.json()
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error ?? '쿠팡·비축 제외 상태를 변경하지 못했습니다.')
        }
        setStatusToast(
          nextExcluded
            ? `${row.productName} (${row.sku})을 쿠팡·전용 비축재고로 악성 목록에서 제외했습니다.`
            : `${row.productName} (${row.sku})의 비축 제외를 해제해 악성재고 분석에 복원했습니다.`,
        )
        await fetchDeadStock()
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '비축 제외 처리 중 오류가 발생했습니다.')
      } finally {
        setTogglingSku(null)
      }
    },
    [fetchDeadStock],
  )

  const openDetailDrawer = useCallback(async (row: DeadStockRow) => {
    setSelectedRow(row)
    setDrawerDetail(null)
    setDrawerLoading(true)
    try {
      const qs = new URLSearchParams({
        section: 'sku_detail',
        sku: row.sku,
        period: 'annual_2026',
      })
      const res = await fetch(`/api/analytics/product-intelligence?${qs.toString()}`, {
        cache: 'no-store',
      })
      const json = await res.json()
      if (res.ok && json?.detail) {
        setDrawerDetail(json.detail as SkuIntelligenceDetail)
      }
    } catch {
      // Keep drawer open with row-level data & bundle simulator
    } finally {
      setDrawerLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedRow) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedRow(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedRow])

  const handleSelectGrade = (next: ActiveDeadGradeFilter) => {
    setViewMode('active')
    setGradeFilter(next)
    setPage(1)
  }

  const handleToggleExcludeRecent = () => {
    const next = !excludeRecentArrivals
    setExcludeRecentArrivals(next)
    void fetchDeadStock({ excludeRecentArrivals: next })
  }

  const handleWarehouseScopeChange = (nextScope: DeadStockWarehouseScope) => {
    if (nextScope === warehouseScope) return
    setWarehouseScope(nextScope)
    setZoneFilter('all')
    void fetchDeadStock({ warehouseScope: nextScope })
  }

  const activePoolRows = viewMode === 'reserve_excluded' ? reserveExcludedRows : allRiskRows

  // Extract distinct warehouse zones present in current pool with counts
  const availableZones = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of activePoolRows) {
      for (const z of row.warehouseZones) {
        if (!z) continue
        counts.set(z, (counts.get(z) ?? 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko-KR'))
      .map(([zone, count]) => ({ zone, count }))
  }, [activePoolRows])

  // Client-side instant filtering & sorting over ALL risk SKUs (zero missing items)
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matched = activePoolRows.filter((row) => {
      if (viewMode === 'active' && gradeFilter !== 'all_risk' && row.grade !== gradeFilter) return false
      if (zoneFilter !== 'all' && !row.warehouseZones.includes(zoneFilter)) return false
      if (!q) return true
      return (
        row.sku.toLowerCase().includes(q) ||
        row.productName.toLowerCase().includes(q) ||
        (row.optionName ?? '').toLowerCase().includes(q) ||
        row.warehouseLocation.toLowerCase().includes(q) ||
        row.warehouseZones.some((z) => z.toLowerCase().includes(q)) ||
        (row.reserveExclusionReason ?? '').toLowerCase().includes(q)
      )
    })
    return sortDeadStockRows(matched, sortKey)
  }, [activePoolRows, viewMode, gradeFilter, zoneFilter, search, sortKey])

  const filteredTotals = useMemo(() => {
    let totalQty = 0
    let totalCapital = 0
    let maxCap = 1
    for (const row of filteredRows) {
      totalQty += row.currentStockQty
      totalCapital += row.tiedUpCapitalKrw
      if (row.tiedUpCapitalKrw > maxCap) maxCap = row.tiedUpCapitalKrw
    }
    return {
      count: filteredRows.length,
      totalQty,
      totalCapital: Math.round(totalCapital),
      maxCapital: maxCap,
    }
  }, [filteredRows])

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pageStartIdx = (safePage - 1) * pageSize
  const pagedRows = useMemo(
    () => filteredRows.slice(pageStartIdx, pageStartIdx + pageSize),
    [filteredRows, pageStartIdx, pageSize],
  )

  const exportHref = useMemo(() => {
    const qs = new URLSearchParams({
      deadStockFilter: gradeFilter,
      excludeRecentArrivals: excludeRecentArrivals ? '1' : '0',
      warehouseScope,
      includeReserveExcluded: '0',
      sort: sortKey,
    })
    if (zoneFilter !== 'all') qs.set('zone', zoneFilter)
    if (search.trim()) qs.set('search', search.trim())
    return `/api/analytics/product-intelligence/export?${qs.toString()}`
  }, [gradeFilter, excludeRecentArrivals, warehouseScope, sortKey, zoneFilter, search])

  const riskShareOfInventory =
    summary.totalInventoryValueKrw > 0
      ? summary.totalRiskValueKrw / summary.totalInventoryValueKrw
      : 0

  const reserveExcludedCount = summary.reserveExcludedSkuCount ?? reserveExcludedRows.length
  const reserveExcludedValueKrw = summary.reserveExcludedValueKrw ?? 0
  const coupangZoneStockQty = summary.coupangZoneStockQty ?? 0
  const coupangZoneValueKrw = summary.coupangZoneValueKrw ?? 0
  const generatedDateLabel = generatedAt.slice(0, 10)

  const kpiCards: Array<{
    key: ActiveDeadGradeFilter
    title: string
    subtitle: string
    count: number
    qty: number
    valueKrw: number
    accentClass: string
    activeRingClass: string
    valueClass: string
  }> = [
    {
      key: 'all_risk',
      title: '전체 악성·저회전 재고',
      subtitle: `전체 재고자산 대비 ${formatPct(riskShareOfInventory, 1)}`,
      count: summary.totalRiskSkuCount,
      qty: summary.totalRiskQty,
      valueKrw: summary.totalRiskValueKrw,
      accentClass: 'border-slate-200 bg-card hover:border-slate-300',
      activeRingClass: 'border-slate-900 ring-2 ring-slate-900/15 bg-slate-50/70',
      valueClass: 'text-slate-900',
    },
    {
      key: 'critical_90d',
      title: '🚨 3개월(90일+) 무회전',
      subtitle: '3개월간 판매 0건 · 최우선 소진',
      count: summary.critical90Count,
      qty: summary.critical90Qty,
      valueKrw: summary.critical90ValueKrw,
      accentClass: 'border-rose-200 bg-rose-50/40 hover:border-rose-300 hover:bg-rose-50/70',
      activeRingClass: 'border-rose-600 ring-2 ring-rose-500/25 bg-rose-50',
      valueClass: 'text-rose-700',
    },
    {
      key: 'warning_60d',
      title: '⚠️ 2개월(60~89일) 무회전',
      subtitle: '악성 진입 경고 · 최근 60일 판매 0건',
      count: summary.warning60Count,
      qty: summary.warning60Qty,
      valueKrw: summary.warning60ValueKrw,
      accentClass: 'border-amber-200 bg-amber-50/40 hover:border-amber-300 hover:bg-amber-50/70',
      activeRingClass: 'border-amber-500 ring-2 ring-amber-500/25 bg-amber-50',
      valueClass: 'text-amber-800',
    },
    {
      key: 'overstock_180d',
      title: '🐢 저회전 과잉재고 (180일+)',
      subtitle: '소진 예상 6개월 이상 현금 묶임',
      count: summary.overstock180Count,
      qty: summary.overstock180Qty,
      valueKrw: summary.overstock180ValueKrw,
      accentClass: 'border-yellow-200 bg-yellow-50/35 hover:border-yellow-300 hover:bg-yellow-50/70',
      activeRingClass: 'border-yellow-600 ring-2 ring-yellow-500/25 bg-yellow-50',
      valueClass: 'text-yellow-900',
    },
  ]

  const quickTabs: Array<{ key: ActiveDeadGradeFilter; label: string; count: number }> = [
    { key: 'all_risk', label: '전체', count: summary.totalRiskSkuCount },
    { key: 'critical_90d', label: '🚨 3개월 무회전', count: summary.critical90Count },
    { key: 'warning_60d', label: '⚠️ 2개월 무회전', count: summary.warning60Count },
    { key: 'overstock_180d', label: '🐢 저회전 과잉(180일+)', count: summary.overstock180Count },
  ]

  return (
    <div className="min-w-0 space-y-4 overflow-x-hidden">
      {/* Header */}
      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-foreground">악성재고</h1>
              <span className="inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">
                {warehouseScope === 'general_only'
                  ? '1창고 순수 재고 기준 (쿠팡존 제외)'
                  : '전체 창고 기준 (쿠팡존 포함)'}
              </span>
              {loading && (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  갱신 중...
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              전체 유재고 {wonFmt.format(summary.inStockSkuCount)}종 (총 재고자산{' '}
              <span className="font-semibold text-foreground">{formatWon(summary.totalInventoryValueKrw)}</span>) 중
              제외·보호 품목(쿠팡 비축·브랜드 보호·촬영소품 {wonFmt.format(reserveExcludedCount)}종 ·{' '}
              {formatCompactWon(reserveExcludedValueKrw)})을 제외하고 실제 무회전·저회전 위험 재고만 정확히 선별합니다.
              {summary.costMissingSkuCount > 0 && (
                <span className="ml-1 text-amber-700">
                  (원가 미등록 {wonFmt.format(summary.costMissingSkuCount)}종 별도)
                </span>
              )}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground tabular-nums">기준일 {generatedDateLabel}</span>
            <button
              type="button"
              onClick={() => fetchDeadStock()}
              disabled={loading}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-background px-3 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              새로고침
            </button>
          </div>
        </div>
      </section>

      {statusToast && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs font-medium text-sky-900"
        >
          <span>{statusToast}</span>
          <button
            type="button"
            onClick={() => setStatusToast(null)}
            aria-label="안내 닫기"
            className="rounded p-1 text-sky-700 hover:bg-sky-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {/* 4 Clickable Turnover / Dead-Stock KPI Cards */}
      <section aria-label="악성재고 회전율 분류 요약 KPI" className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        {kpiCards.map((card) => {
          const active = viewMode === 'active' && gradeFilter === card.key
          return (
            <button
              key={card.key}
              type="button"
              aria-pressed={active}
              onClick={() => handleSelectGrade(card.key)}
              className={`group flex min-w-0 flex-col justify-between rounded-xl border p-3.5 text-left shadow-xs transition-all sm:p-4 ${
                active ? card.activeRingClass : card.accentClass
              }`}
            >
              <div className="flex items-start justify-between gap-1.5">
                <span className="text-xs font-bold leading-snug text-foreground sm:text-[13px]">
                  {card.title}
                </span>
                {active && (
                  <span className="shrink-0 rounded-full bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    선택됨
                  </span>
                )}
              </div>

              <div className={`mt-2 text-lg font-extrabold tabular-nums tracking-tight sm:text-2xl ${card.valueClass}`}>
                {formatWon(card.valueKrw)}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-semibold tabular-nums text-foreground/85 sm:text-xs">
                <span>{wonFmt.format(card.count)}종</span>
                <span className="text-muted-foreground">·</span>
                <span>{wonFmt.format(card.qty)}개</span>
              </div>
              <p className="mt-1 truncate text-[11px] text-muted-foreground">{card.subtitle}</p>
            </button>
          )
        })}
      </section>

      {/* Main Workspace Card: Compact Control Bar + High-Density Table / Mobile Cards + Pagination */}
      <section className="rounded-xl border bg-card shadow-xs">
        {/* Compact Control Bar (flex-wrap responsive) */}
        <div className="space-y-2.5 border-b p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Quick Filter Tabs synced 1:1 with KPI Cards */}
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="tablist"
              aria-label="악성재고 등급 빠른 필터"
            >
              {quickTabs.map((tab) => {
                const active = viewMode === 'active' && gradeFilter === tab.key
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleSelectGrade(tab.key)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? tab.key === 'critical_90d'
                          ? 'border-rose-600 bg-rose-600 text-white shadow-xs'
                          : tab.key === 'warning_60d'
                            ? 'border-amber-500 bg-amber-500 text-white shadow-xs'
                            : tab.key === 'overstock_180d'
                              ? 'border-yellow-600 bg-yellow-600 text-white shadow-xs'
                              : 'border-slate-900 bg-slate-900 text-white shadow-xs'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums ${
                        active ? 'bg-white/20 text-white' : 'bg-muted text-foreground'
                      }`}
                    >
                      {wonFmt.format(tab.count)}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* Right Actions: Reserve-Excluded View Toggle + Excel Download */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={viewMode === 'reserve_excluded'}
                onClick={() => {
                  setViewMode((m) => (m === 'reserve_excluded' ? 'active' : 'reserve_excluded'))
                  setZoneFilter('all')
                  setPage(1)
                }}
                className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-semibold transition-colors ${
                  viewMode === 'reserve_excluded'
                    ? 'border-sky-600 bg-sky-600 text-white shadow-xs'
                    : 'border-sky-200 bg-sky-50/70 text-sky-900 hover:bg-sky-100'
                }`}
              >
                <ShieldCheck className="size-3.5" />
                <span>제외·보호 품목 보기 ({wonFmt.format(reserveExcludedCount)}종)</span>
              </button>

              <a
                href={exportHref}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
              >
                <Download className="size-3.5" />
                엑셀(.xlsx) 다운로드
              </a>
            </div>
          </div>

          {/* Warehouse Scope Selector + 30d Recent Switch + Zone + Search + Sort */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Warehouse Scope Segmented Filter */}
            <div
              className="inline-flex flex-wrap items-center rounded-lg border bg-muted/40 p-0.5 text-xs font-semibold"
              role="group"
              aria-label="창고 재고 산정 기준"
            >
              <button
                type="button"
                aria-pressed={warehouseScope === 'general_only'}
                disabled={loading}
                onClick={() => handleWarehouseScopeChange('general_only')}
                className={`rounded-md px-2.5 py-1.5 transition-colors ${
                  warehouseScope === 'general_only'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                1창고 순수 재고 (쿠팡존 제외)
              </button>
              <button
                type="button"
                aria-pressed={warehouseScope === 'all'}
                disabled={loading}
                onClick={() => handleWarehouseScopeChange('all')}
                className={`rounded-md px-2.5 py-1.5 transition-colors ${
                  warehouseScope === 'all'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                전체 창고 (쿠팡존 포함)
              </button>
            </div>

            {/* 30d Recent Arrival Protection Switch */}
            <button
              type="button"
              role="switch"
              aria-checked={excludeRecentArrivals}
              onClick={handleToggleExcludeRecent}
              disabled={loading}
              className={`inline-flex h-9 items-center gap-2 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                excludeRecentArrivals
                  ? 'border-indigo-200 bg-indigo-50/70 text-indigo-900'
                  : 'border-border bg-background text-muted-foreground'
              }`}
            >
              <span
                aria-hidden="true"
                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                  excludeRecentArrivals ? 'bg-indigo-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block size-3 rounded-full bg-white shadow transition-transform ${
                    excludeRecentArrivals ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`}
                />
              </span>
              <span>신규 입고 30일 이내 제외</span>
              <span className="rounded-full bg-white/90 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-indigo-700 ring-1 ring-inset ring-indigo-200">
                {wonFmt.format(summary.protectedRecentArrivalCount)}건 보호
              </span>
            </button>

            {/* Warehouse Zone Filter */}
            {availableZones.length > 0 && (
              <select
                aria-label="창고 구역 필터"
                value={zoneFilter}
                onChange={(e) => {
                  setZoneFilter(e.target.value)
                  setPage(1)
                }}
                className="h-9 rounded-md border bg-background px-2.5 text-base font-medium sm:text-xs"
              >
                <option value="all">창고 구역 전체 ({wonFmt.format(activePoolRows.length)})</option>
                {availableZones.map((z) => (
                  <option key={z.zone} value={z.zone}>
                    {z.zone} ({wonFmt.format(z.count)}종)
                  </option>
                ))}
              </select>
            )}

            {/* Search Input (>= 16px on mobile to prevent iOS zoom) */}
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                aria-label="악성재고 검색"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setPage(1)
                }}
                placeholder="SKU · 상품명 · 옵션 · 창고 로케이션..."
                className="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-base sm:text-xs"
              />
            </div>

            {/* Sort Select */}
            <select
              aria-label="정렬 기준"
              value={sortKey}
              onChange={(e) => {
                setSortKey(e.target.value as DeadStockSortKey)
                setPage(1)
              }}
              className="h-9 rounded-md border bg-background px-2.5 text-base font-medium sm:text-xs"
            >
              <option value="capital">묶인 원가 총액 큰 순</option>
              <option value="stock">재고 수량 많은 순</option>
              <option value="unsold_days">무판매 기간 긴 순</option>
              <option value="clearance_days">예상 소진기간 긴 순</option>
            </select>
          </div>

          {/* Reserve-Excluded Mode Banner */}
          {viewMode === 'reserve_excluded' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs text-sky-950">
              <div className="flex items-center gap-1.5 font-medium">
                <ShieldCheck className="size-4 shrink-0 text-sky-600" />
                <span>
                  쿠팡 납품 비축 · 브랜드 가격보호 · 스튜디오 촬영소품으로 지정되어{' '}
                  <strong>악성·과잉재고 집계에서 제외된 품목</strong>입니다. 언제든{' '}
                  <strong className="text-sky-800">악성 복원</strong> 버튼으로 다시 포함할 수 있습니다.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewMode('active')}
                className="rounded-md border border-sky-300 bg-white px-2.5 py-1 text-xs font-semibold text-sky-900 hover:bg-sky-50"
              >
                악성재고 목록으로 돌아가기
              </button>
            </div>
          )}

          {/* Filtered Summary Line */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
              <span>
                {viewMode === 'reserve_excluded' ? '비축 제외 품목' : '조회 결과'}{' '}
                <strong className="text-foreground">{wonFmt.format(filteredTotals.count)}종</strong> · 총 재고{' '}
                <strong className="text-foreground">{wonFmt.format(filteredTotals.totalQty)}개</strong> · 묶인 원가 합계{' '}
                <strong className={viewMode === 'reserve_excluded' ? 'text-sky-700' : 'text-rose-700'}>
                  {formatWon(filteredTotals.totalCapital)}
                </strong>
              </span>
              {warehouseScope === 'general_only' && coupangZoneStockQty > 0 && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                  쿠팡존 재고 {wonFmt.format(coupangZoneStockQty)}개 ({formatCompactWon(coupangZoneValueKrw)}) 별도 분리됨
                </span>
              )}
            </div>
            <div className="text-[11px]">
              행을 클릭하면 상세 이력과 <strong className="text-foreground">박리다매 묶음 손익 시뮬레이터</strong>를 볼 수 있습니다.
            </div>
          </div>
        </div>

        {/* Desktop High-Density Table (hidden < md) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[1420px] border-collapse text-sm">
            <thead className="border-b bg-slate-50 text-xs text-slate-600">
              <tr>
                <th className="sticky left-0 z-20 w-[124px] border-r border-slate-200/80 bg-slate-50 px-3 py-2.5 text-left font-semibold">
                  {viewMode === 'reserve_excluded' ? '제외 구분' : '회전 상태'}
                </th>
                <th className="min-w-[230px] px-3 py-2.5 text-left font-semibold">
                  SKU / 상품명 · 옵션명
                </th>
                <th className="min-w-[135px] px-3 py-2.5 text-left font-semibold">
                  창고 위치
                </th>
                <th className="w-[104px] px-3 py-2.5 text-right font-semibold">
                  현재 재고
                </th>
                <th className="w-[110px] px-3 py-2.5 text-right font-semibold">
                  확정 단가
                </th>
                <th className="min-w-[162px] px-3 py-2.5 text-right font-semibold">
                  묶인 재고원가 총액
                </th>
                <th className="min-w-[126px] px-3 py-2.5 text-right font-semibold">
                  최근 판매 (30/90일/1년)
                </th>
                <th className="min-w-[155px] px-3 py-2.5 text-left font-semibold">
                  마지막 판매일 · 쇼핑몰
                </th>
                <th className="min-w-[130px] px-3 py-2.5 text-right font-semibold">
                  예상 소진기간
                </th>
                <th className="min-w-[195px] px-3 py-2.5 text-left font-semibold">
                  {viewMode === 'reserve_excluded' ? '비축 제외 사유' : '소진 처방 제안'}
                </th>
                <th className="w-[118px] px-3 py-2.5 text-center font-semibold">
                  비축 관리
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {pagedRows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-12 text-center text-sm text-muted-foreground">
                    {viewMode === 'reserve_excluded'
                      ? '쿠팡·전용 비축으로 제외된 품목이 없습니다.'
                      : '조건에 해당하는 악성·저회전 재고 품목이 없습니다.'}
                  </td>
                </tr>
              ) : (
                pagedRows.map((row) => {
                  const gradeInfo = getGradeDisplay(row.grade)
                  const wh = formatWarehouseDisplay(row)
                  const lastSale = formatLastSaleDisplay(row)
                  const clearance = formatClearanceDisplay(row)
                  const prescription = formatDeadStockActionPrescription(row)
                  const isExcluded = Boolean(row.isReserveExcluded)
                  const isToggling = togglingSku === row.sku
                  const barPct = Math.min(
                    100,
                    Math.round((row.tiedUpCapitalKrw / filteredTotals.maxCapital) * 100),
                  )

                  return (
                    <tr
                      key={row.sku}
                      onClick={() => openDetailDrawer(row)}
                      className="group cursor-pointer transition-colors hover:bg-rose-50/40"
                    >
                      <td className="sticky left-0 z-10 border-r border-slate-100 bg-card px-3 py-2.5 align-top group-hover:bg-rose-50">
                        {isExcluded ? (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-sky-200 bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-900">
                            <ShieldCheck className="size-3" />
                            {getExclusionShortBadge(row.reserveExclusionReason)}
                          </span>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-bold ${gradeInfo.badgeClass}`}
                          >
                            <span className={`size-1.5 rounded-full ${gradeInfo.dotClass}`} />
                            {gradeInfo.shortLabel}
                          </span>
                        )}
                      </td>

                      <td className="max-w-[270px] px-3 py-2.5 align-top">
                        <div className="truncate font-semibold text-foreground" title={row.productName}>
                          {row.productName}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="font-mono font-medium text-slate-600">{row.sku}</span>
                          {row.optionName && (
                            <span className="truncate" title={row.optionName}>
                              · {row.optionName}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 align-top text-xs">
                        <div className="font-mono font-semibold text-foreground">{wh.primary}</div>
                        {wh.secondary && (
                          <div className="text-[11px] text-muted-foreground">{wh.secondary}</div>
                        )}
                        {warehouseScope === 'general_only' && (row.coupangStockQty ?? 0) > 0 && (
                          <div className="mt-0.5 text-[10px] font-medium text-sky-700">
                            쿠팡존 별도 {wonFmt.format(row.coupangStockQty ?? 0)}개
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top tabular-nums">
                        <div className="font-bold text-foreground">
                          {wonFmt.format(row.currentStockQty)}개
                        </div>
                        {row.availableStockQty !== row.currentStockQty && (
                          <div className="text-[10px] text-muted-foreground">
                            가용 {wonFmt.format(row.availableStockQty)}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top tabular-nums">
                        {row.unitCostKrw !== null ? (
                          <>
                            <div className="font-medium text-foreground">
                              {formatWon(row.unitCostKrw)}
                            </div>
                            <div className="text-[10px] text-muted-foreground">
                              {formatUnitCostSourceLabel(row.costSource)}
                            </div>
                          </>
                        ) : (
                          <span className="text-xs font-medium text-amber-700">원가 미등록</span>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top">
                        <div className={`font-extrabold tabular-nums ${isExcluded ? 'text-sky-700' : 'text-rose-700'}`}>
                          {formatWon(row.tiedUpCapitalKrw)}
                        </div>
                        <div className={`mt-1 h-1.5 w-full overflow-hidden rounded-full ${isExcluded ? 'bg-sky-100' : 'bg-rose-100'}`}>
                          <div
                            className={`h-full rounded-full ${isExcluded ? 'bg-sky-500' : 'bg-rose-500'}`}
                            style={{ width: `${Math.max(row.tiedUpCapitalKrw > 0 ? 4 : 0, barPct)}%` }}
                          />
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right align-top text-xs tabular-nums">
                        <div>
                          <span className="text-muted-foreground">30일 </span>
                          <strong className={row.sold30dQty === 0 ? 'text-rose-700' : 'text-foreground'}>
                            {wonFmt.format(row.sold30dQty)}
                          </strong>
                          <span className="mx-1 text-muted-foreground">/</span>
                          <span className="text-muted-foreground">90일 </span>
                          <strong className={row.sold90dQty === 0 ? 'text-rose-700' : 'text-foreground'}>
                            {wonFmt.format(row.sold90dQty)}
                          </strong>
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          1년 {wonFmt.format(row.sold365dQty)}개
                        </div>
                      </td>

                      <td className="px-3 py-2.5 align-top text-xs">
                        <div className={`font-semibold ${lastSale.isNone ? 'text-rose-700' : 'text-foreground'}`}>
                          {lastSale.headline}
                        </div>
                        {lastSale.subline && (
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {lastSale.subline}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top text-xs font-semibold tabular-nums">
                        <span className={clearance.isNoSale ? 'text-rose-700' : 'text-amber-800'}>
                          {clearance.text}
                        </span>
                      </td>

                      <td className="px-3 py-2.5 align-top">
                        {isExcluded ? (
                          <span className="inline-flex rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-900">
                            {row.reserveExclusionReason ?? '쿠팡·전용 비축재고'}
                          </span>
                        ) : (
                          <span
                            title={prescription.detailHint}
                            className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getPrescriptionStyle(
                              row.prescriptionCode,
                            )}`}
                          >
                            {prescription.badgeLabel}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-center align-top">
                        <button
                          type="button"
                          disabled={isToggling || loading}
                          onClick={(event) => {
                            event.stopPropagation()
                            void handleToggleReserveExclusion(row, !isExcluded)
                          }}
                          className={`inline-flex min-h-8 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                            isExcluded
                              ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                              : 'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100'
                          }`}
                        >
                          {isToggling ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : isExcluded ? (
                            <RotateCcw className="size-3" />
                          ) : (
                            <ShieldCheck className="size-3" />
                          )}
                          <span>{isExcluded ? '악성 복원' : '쿠팡/비축 제외'}</span>
                        </button>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Card List (< md, zero horizontal overflow on 390x844) */}
        <div className="divide-y md:hidden">
          {pagedRows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              {viewMode === 'reserve_excluded'
                ? '쿠팡·전용 비축으로 제외된 품목이 없습니다.'
                : '조건에 해당하는 악성·저회전 재고 품목이 없습니다.'}
            </div>
          ) : (
            pagedRows.map((row) => {
              const gradeInfo = getGradeDisplay(row.grade)
              const wh = formatWarehouseDisplay(row)
              const lastSale = formatLastSaleDisplay(row)
              const clearance = formatClearanceDisplay(row)
              const prescription = formatDeadStockActionPrescription(row)
              const isExcluded = Boolean(row.isReserveExcluded)
              const isToggling = togglingSku === row.sku

              return (
                <div key={row.sku} className="p-3.5">
                  <button
                    type="button"
                    onClick={() => openDetailDrawer(row)}
                    className="flex w-full min-w-0 flex-col gap-2 text-left transition-colors active:bg-rose-50/50"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {isExcluded ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-900">
                            <ShieldCheck className="size-3" />
                            {getExclusionShortBadge(row.reserveExclusionReason)} 제외
                          </span>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${gradeInfo.badgeClass}`}
                          >
                            <span className={`size-1.5 rounded-full ${gradeInfo.dotClass}`} />
                            {gradeInfo.shortLabel}
                          </span>
                        )}
                        <span className="font-mono text-xs font-medium text-muted-foreground">
                          {row.sku}
                        </span>
                      </div>
                      <span className={`shrink-0 text-sm font-extrabold tabular-nums ${isExcluded ? 'text-sky-700' : 'text-rose-700'}`}>
                        {formatWon(row.tiedUpCapitalKrw)}
                      </span>
                    </div>

                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-foreground">
                        {row.productName}
                      </div>
                      {row.optionName && (
                        <div className="truncate text-xs text-muted-foreground">{row.optionName}</div>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px] tabular-nums">
                      <div>
                        <div className="text-muted-foreground">현재 재고</div>
                        <div className="font-bold text-foreground">{wonFmt.format(row.currentStockQty)}개</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">확정 단가</div>
                        <div className="font-semibold text-foreground">
                          {row.unitCostKrw !== null ? formatWon(row.unitCostKrw) : '미등록'}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">30 / 90 / 1년</div>
                        <div className="font-semibold text-foreground">
                          {wonFmt.format(row.sold30dQty)} / {wonFmt.format(row.sold90dQty)} / {wonFmt.format(row.sold365dQty)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                      <span className="font-mono font-medium text-slate-600">{wh.primary}</span>
                      <span className={clearance.isNoSale ? 'font-semibold text-rose-700' : 'font-medium text-amber-800'}>
                        {clearance.text}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                      <span className="truncate text-muted-foreground">
                        {lastSale.headline}
                        {lastSale.subline ? ` (${lastSale.subline})` : ''}
                      </span>
                      <span
                        className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                          isExcluded
                            ? 'border-sky-200 bg-sky-50 text-sky-900'
                            : getPrescriptionStyle(row.prescriptionCode)
                        }`}
                      >
                        {isExcluded
                          ? row.reserveExclusionReason ?? '쿠팡·전용 비축재고'
                          : prescription.badgeLabel}
                      </span>
                    </div>
                  </button>

                  {/* Touch-friendly (>= 44px) 1-Click Coupang/Reserve Exclusion Button */}
                  <div className="mt-2.5 flex justify-end">
                    <button
                      type="button"
                      disabled={isToggling || loading}
                      onClick={() => void handleToggleReserveExclusion(row, !isExcluded)}
                      className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        isExcluded
                          ? 'border-slate-300 bg-white text-slate-800 active:bg-slate-100'
                          : 'border-sky-200 bg-sky-50 text-sky-900 active:bg-sky-100'
                      }`}
                    >
                      {isToggling ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : isExcluded ? (
                        <RotateCcw className="size-3.5" />
                      ) : (
                        <ShieldCheck className="size-3.5" />
                      )}
                      <span>{isExcluded ? '제외 해제 (악성 복원)' : '쿠팡/비축 제외'}</span>
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Pagination Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-3 text-xs sm:px-4">
          <div className="flex items-center gap-2 text-muted-foreground tabular-nums">
            <span>
              {filteredRows.length === 0
                ? '0건'
                : `${wonFmt.format(pageStartIdx + 1)}~${wonFmt.format(
                    Math.min(pageStartIdx + pageSize, filteredRows.length),
                  )} / 총 ${wonFmt.format(filteredRows.length)}종`}
            </span>
            <select
              aria-label="페이지당 표시 행 수"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value))
                setPage(1)
              }}
              className="h-8 rounded border bg-background px-2 text-xs font-medium text-foreground"
            >
              <option value={50}>50개씩</option>
              <option value={100}>100개씩</option>
              <option value={200}>200개씩</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className="inline-flex h-8 items-center gap-1 rounded border bg-background px-2.5 font-medium hover:bg-muted disabled:opacity-40"
            >
              <ChevronLeft className="size-3.5" />
              이전
            </button>
            <span className="px-2 font-semibold tabular-nums text-foreground">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className="inline-flex h-8 items-center gap-1 rounded border bg-background px-2.5 font-medium hover:bg-muted disabled:opacity-40"
            >
              다음
              <ChevronRight className="size-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Row Click Detail Drawer (Desktop Right Slide-over / Mobile 390x844 Fullscreen Sheet) */}
      {selectedRow && (
        <DeadStockDetailSheet
          row={selectedRow}
          detail={drawerDetail}
          loading={drawerLoading}
          togglingReserve={togglingSku === selectedRow.sku}
          onToggleReserve={(nextExcluded) => void handleToggleReserveExclusion(selectedRow, nextExcluded)}
          onClose={() => setSelectedRow(null)}
        />
      )}
    </div>
  )
}

function DeadStockDetailSheet({
  row,
  detail,
  loading,
  togglingReserve,
  onToggleReserve,
  onClose,
}: {
  row: DeadStockRow
  detail: SkuIntelligenceDetail | null
  loading: boolean
  togglingReserve: boolean
  onToggleReserve: (nextExcluded: boolean) => void
  onClose: () => void
}) {
  const [channelPreset, setChannelPreset] = useState<ClearanceChannelPresetKey>('always')
  const [shippingAndBoxKrw, setShippingAndBoxKrw] = useState<number>(2000)

  const selectedPreset =
    CLEARANCE_CHANNEL_FEE_PRESETS.find((p) => p.key === channelPreset) ??
    CLEARANCE_CHANNEL_FEE_PRESETS[0]

  const effectiveUnitCost = detail?.unitCostKrw ?? row.unitCostKrw
  const effectiveCostSource = detail?.costSource ?? row.costSource
  const simulationTiers = useMemo(
    () =>
      calculateClearanceBundleSimulation({
        unitCostKrw: effectiveUnitCost,
        currentStockQty: row.currentStockQty,
        shippingAndBoxKrw,
        feeRate: selectedPreset.feeRate,
      }),
    [effectiveUnitCost, row.currentStockQty, shippingAndBoxKrw, selectedPreset.feeRate],
  )

  const gradeInfo = getGradeDisplay(row.grade)
  const wh = formatWarehouseDisplay(row)
  const lastSale = formatLastSaleDisplay(row)
  const clearance = formatClearanceDisplay(row)
  const prescription = formatDeadStockActionPrescription(row)
  const isExcluded = Boolean(row.isReserveExcluded)

  const maxMonthSales = useMemo(
    () => Math.max(1, ...(detail?.monthlyTrend.map((m) => m.salesKrw) ?? [1])),
    [detail],
  )

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label={`${row.sku} 악성재고 상세`}
      onClick={onClose}
    >
      <div
        className="flex h-dvh w-full flex-col bg-background shadow-2xl lg:max-w-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Top Bar with [← 목록으로] */}
        <div className="flex items-center justify-between gap-2 border-b bg-background px-3 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <ArrowLeft className="size-4" />
            <span>목록으로</span>
          </button>

          {isExcluded ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-900">
              <ShieldCheck className="size-3" />
              쿠팡·비축 제외됨
            </span>
          ) : (
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${gradeInfo.badgeClass}`}
            >
              <span className={`size-1.5 rounded-full ${gradeInfo.dotClass}`} />
              {gradeInfo.shortLabel}
            </span>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="상세 닫기"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Scrollable Detail Content */}
        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain p-4 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:p-5">
          {/* Product Heading + 1-Click Reserve Toggle */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="font-mono text-xs font-semibold text-indigo-600">{row.sku}</div>
              <h2 className="mt-0.5 text-lg font-bold leading-snug text-foreground">
                {row.productName}
              </h2>
              {row.optionName && (
                <p className="mt-0.5 text-xs text-muted-foreground">{row.optionName}</p>
              )}
            </div>

            <button
              type="button"
              disabled={togglingReserve}
              onClick={() => onToggleReserve(!isExcluded)}
              className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3.5 text-xs font-bold transition-colors disabled:opacity-50 ${
                isExcluded
                  ? 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  : 'border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100'
              }`}
            >
              {togglingReserve ? (
                <Loader2 className="size-4 animate-spin" />
              ) : isExcluded ? (
                <RotateCcw className="size-4" />
              ) : (
                <ShieldCheck className="size-4" />
              )}
              <span>{isExcluded ? '비축 제외 해제 (악성 복원)' : '쿠팡/비축 제외 (악성 아님)'}</span>
            </button>
          </div>

          {/* Stock, Cost & Location Grid */}
          <div className="grid grid-cols-2 gap-3 rounded-xl border bg-muted/20 p-3.5 text-xs">
            <div>
              <div className="flex items-center gap-1 text-muted-foreground">
                <Warehouse className="size-3.5" />
                창고 로케이션
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-foreground">{wh.primary}</div>
              <div className="text-[11px] text-muted-foreground">
                {row.warehouseZones.join(', ') || '구역 미지정'}
                {(row.coupangStockQty ?? 0) > 0
                  ? ` · 쿠팡존 별도 ${wonFmt.format(row.coupangStockQty ?? 0)}개`
                  : ''}
              </div>
            </div>

            <div>
              <div className="text-muted-foreground">현재 재고 / 가용 재고</div>
              <div className="mt-1 text-sm font-bold tabular-nums text-foreground">
                {wonFmt.format(row.currentStockQty)}개
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  (가용 {wonFmt.format(row.availableStockQty)}개)
                </span>
              </div>
              <div className="text-[11px] font-semibold text-rose-700 tabular-nums">
                묶인 원가 {formatWon(row.tiedUpCapitalKrw)}
              </div>
            </div>

            <div>
              <div className="text-muted-foreground">확정 단가 (원가)</div>
              <div className="mt-1 text-sm font-bold tabular-nums text-foreground">
                {effectiveUnitCost !== null ? formatWon(effectiveUnitCost) : '원가 미등록'}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {formatUnitCostSourceLabel(effectiveCostSource)}
                {detail?.latestImportBatchCode ? ` · 항차 ${detail.latestImportBatchCode}` : ''}
              </div>
            </div>

            <div>
              <div className="text-muted-foreground">최근 판매 · 마지막 판매일</div>
              <div className="mt-1 text-sm font-bold tabular-nums text-foreground">
                30일 {wonFmt.format(row.sold30dQty)} · 90일 {wonFmt.format(row.sold90dQty)} · 1년{' '}
                {wonFmt.format(row.sold365dQty)}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {lastSale.headline}
                {lastSale.subline ? ` (${lastSale.subline})` : ''}
              </div>
            </div>
          </div>

          {/* Action Prescription Callout */}
          <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-bold text-rose-900">
                <AlertTriangle className="size-4 text-rose-600" />
                추천 소진 처방
              </span>
              <span className="font-semibold tabular-nums text-rose-800">{clearance.text}</span>
            </div>
            <div className="mt-2">
              <span
                className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-bold ${getPrescriptionStyle(
                  row.prescriptionCode,
                )}`}
              >
                {prescription.badgeLabel}
              </span>
              <p className="mt-1.5 text-[11px] leading-relaxed text-rose-900/85">
                {prescription.detailHint}
              </p>
            </div>
          </div>

          {/* Read-Only Clearance Bundle Break-Even Simulator */}
          <section
            aria-label="박리다매 묶음 손익 빠른 시뮬레이터"
            className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-indigo-950">
                <Calculator className="size-4 text-indigo-600" />
                박리다매 묶음 손익 빠른 시뮬레이터
              </h3>
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                읽기 전용 계산
              </span>
            </div>
            <p className="mt-1 text-[11px] text-indigo-950/75">
              확정 원가({effectiveUnitCost !== null ? formatWon(effectiveUnitCost) : '미등록'}) +
              택배·박스비({formatWon(shippingAndBoxKrw)}) + 채널 수수료({Math.round(selectedPreset.feeRate * 100)}%) 기준
              무료배송 손익분기(원금 회수가) 및 권장 특가가입니다.
            </p>

            {/* Channel Fee Rate Preset Toggle & Shipping Cost Toggle */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="채널 수수료율 선택">
                {CLEARANCE_CHANNEL_FEE_PRESETS.map((preset) => {
                  const active = channelPreset === preset.key
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setChannelPreset(preset.key)}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                        active
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-indigo-200 bg-white text-indigo-900 hover:bg-indigo-50'
                      }`}
                    >
                      {preset.label} {Math.round(preset.feeRate * 100)}%
                    </button>
                  )
                })}
              </div>

              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-muted-foreground">택배+박스</span>
                {([2000, 2500, 3000] as const).map((cost) => (
                  <button
                    key={cost}
                    type="button"
                    aria-pressed={shippingAndBoxKrw === cost}
                    onClick={() => setShippingAndBoxKrw(cost)}
                    className={`rounded border px-1.5 py-0.5 font-semibold tabular-nums ${
                      shippingAndBoxKrw === cost
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {wonFmt.format(cost)}원
                  </button>
                ))}
              </div>
            </div>

            {simulationTiers.length === 0 ? (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <PackageX className="size-4 shrink-0 text-amber-600" />
                확정 단가(원가)가 미등록 상태여서 자동 손익 시뮬레이션을 계산할 수 없습니다.
              </div>
            ) : (
              <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
                {simulationTiers.map((tier) => (
                  <div
                    key={tier.bundleQty}
                    className={`rounded-lg border bg-white p-3 shadow-2xs ${
                      tier.bundleQty === 2
                        ? 'border-indigo-400 ring-1 ring-indigo-300'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-bold text-slate-900">{tier.label}</span>
                      {tier.perUnitSavingsRateVsSingle > 0 && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                          개당 -{Math.round(tier.perUnitSavingsRateVsSingle * 100)}%
                        </span>
                      )}
                    </div>

                    <div className="mt-2 space-y-1.5 text-[11px] tabular-nums">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>원가+배송/박스</span>
                        <span className="font-medium text-foreground">
                          {formatWon(tier.totalDirectCostKrw)}
                        </span>
                      </div>
                      <div className="rounded-md bg-slate-50 px-2 py-1.5">
                        <div className="text-[10px] text-slate-500">손익분기 (원금 회수가)</div>
                        <div className="text-sm font-extrabold text-slate-900">
                          {formatWon(tier.breakEvenPriceKrw)}
                        </div>
                        <div className="text-[10px] text-slate-600">
                          개당 {formatWon(tier.breakEvenPerUnitKrw)}
                        </div>
                      </div>
                      <div className="rounded-md bg-indigo-50/70 px-2 py-1.5">
                        <div className="text-[10px] text-indigo-700">권장 특가가 (+10% 마진)</div>
                        <div className="text-sm font-extrabold text-indigo-700">
                          {formatWon(tier.recommendedPriceKrw)}
                        </div>
                        <div className="text-[10px] text-indigo-900/80">
                          순익 +{formatWon(tier.recommendedNetProfitKrw)} ({formatPct(tier.recommendedMarginRate, 1)})
                        </div>
                      </div>
                      <div className="flex items-center justify-between pt-0.5 text-[10px] text-muted-foreground">
                        <span>전량 소진 주문수</span>
                        <span className="font-semibold text-foreground">
                          약 {wonFmt.format(tier.estimatedOrdersToClear)}건
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Past Channel Sales History */}
          <div>
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-foreground">
              <PackageCheck className="size-4 text-indigo-600" />
              과거 판매 채널 이력 (연간 기준)
            </h3>
            {loading ? (
              <div className="flex items-center justify-center rounded-lg border py-6 text-xs text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" />
                과거 판매 채널 및 월별 추이 불러오는 중...
              </div>
            ) : !detail || detail.channels.length === 0 ? (
              <p className="rounded-lg border py-5 text-center text-xs text-muted-foreground">
                최근 1년 내 세분 채널 출고 이력이 없습니다.
              </p>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold">쇼핑몰</th>
                      <th className="px-3 py-2 text-right font-semibold">비중</th>
                      <th className="px-3 py-2 text-right font-semibold">수량</th>
                      <th className="px-3 py-2 text-right font-semibold">매출액</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {detail.channels.map((ch) => (
                      <tr key={ch.channelName}>
                        <td className="px-3 py-2 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="size-2.5 rounded-full"
                              style={{ backgroundColor: ch.color }}
                            />
                            {ch.channelName}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">
                          {formatPct(ch.share, 1)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {wonFmt.format(ch.quantity)}개
                        </td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">
                          {formatWon(ch.salesKrw)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 12-Month Sales Trend */}
          <div>
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-foreground">
              <TrendingUp className="size-4 text-emerald-600" />
              월별 확정 판매 추이 (최근 12개월)
            </h3>
            {loading ? (
              <div className="rounded-lg border py-5 text-center text-xs text-muted-foreground">
                불러오는 중...
              </div>
            ) : !detail || detail.monthlyTrend.length === 0 ? (
              <p className="rounded-lg border py-5 text-center text-xs text-muted-foreground">
                최근 12개월 월별 매출보고 판매 이력이 없습니다.
              </p>
            ) : (
              <div className="space-y-1.5 rounded-lg border p-3">
                {detail.monthlyTrend.map((m) => {
                  const widthPct = Math.max(
                    m.salesKrw > 0 ? 4 : 0,
                    Math.round((m.salesKrw / maxMonthSales) * 100),
                  )
                  return (
                    <div
                      key={m.reportMonth}
                      className="grid grid-cols-[64px_1fr_84px] items-center gap-2 text-xs"
                    >
                      <span className="font-mono text-muted-foreground">{m.reportMonth}</span>
                      <div className="h-4 overflow-hidden rounded bg-muted">
                        <div
                          className="flex h-full items-center rounded bg-indigo-500 px-1.5 text-[10px] font-semibold text-white"
                          style={{ width: `${widthPct}%` }}
                        >
                          {widthPct >= 28 ? `${wonFmt.format(m.quantity)}개` : ''}
                        </div>
                      </div>
                      <span className="text-right font-semibold tabular-nums">
                        {formatCompactWon(m.salesKrw)}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
