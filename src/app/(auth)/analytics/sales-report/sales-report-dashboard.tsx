'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Building2,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react'
import { AnalyticsHubNav } from '@/components/analytics/analytics-hub-nav'
import {
  classifyChannelShippingAlert,
  computeEntityBreakdown,
  computeGroupSubtotalsAndTotal,
  computeShippingPnlMetrics,
  filterChannelsByEntity,
  getChannelRowNetShippingPnl,
  getChannelShippingAlerts,
  normalizeOwnerEntity,
  safeDiv,
} from '@/lib/analytics/sales-report-formulas'
import type {
  ContributionGrade,
  SalesChannelGroup,
  SalesGroupSubtotal,
  SalesOwnerEntityKey,
  SalesReportChannelRowInput,
  SalesReportDetailResponse,
  SalesReportMonthlyHistoryInput,
  SalesReportPeriodMode,
  SalesReportSkuRowInput,
  SalesReportSnapshotInput,
} from '@/lib/analytics/sales-report-types'
import { ShippingPnlSection } from './shipping-pnl-section'
import { EntityMonthlyTrendChart } from './entity-monthly-trend-chart'

type DashboardTab = 'all' | 'B2B' | 'SPECIAL' | 'B2C' | 'skus'
type ChannelSortKey =
  | 'confirmedSales'
  | 'expectedSettlement'
  | 'grossProfit'
  | 'grossProfitRate'
  | 'shippingDeficit'
type SkuGradeFilter = 'all' | 'top_sa' | 'bc' | 'alert'
type SkuSortKey = 'sales' | 'profit' | 'profitRateAsc' | 'quantity'

const krwFmt = new Intl.NumberFormat('ko-KR')
const CHANNEL_TABLE_COL_COUNT = 12
const SKU_TABLE_COL_COUNT = 9

function formatWon(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  return `${krwFmt.format(Math.round(value))}원`
}

function formatSignedWon(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  const rounded = Math.round(value)
  if (rounded > 0) return `+${krwFmt.format(rounded)}원`
  return `${krwFmt.format(rounded)}원`
}

function formatEok(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs >= 100_000_000) {
    return `${sign}${(abs / 100_000_000).toFixed(2)}억`
  }
  if (abs >= 10_000) {
    return `${sign}${Math.round(abs / 10_000).toLocaleString('ko-KR')}만`
  }
  return `${sign}${krwFmt.format(Math.round(abs))}원`
}

function formatPct(ratio: number | null | undefined, digits = 1): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '-'
  return `${(ratio * 100).toFixed(digits)}%`
}

function formatSignedDeltaPct(
  current: number,
  base: number | null | undefined,
): {
  text: string
  positive: boolean | null
} {
  if (base === null || base === undefined || !Number.isFinite(base) || base <= 0) {
    return { text: '-', positive: null }
  }
  const delta = (current - base) / base
  const pct = (delta * 100).toFixed(1)
  if (delta > 0.0005) return { text: `▲ +${pct}%`, positive: true }
  if (delta < -0.0005) return { text: `▼ ${pct}%`, positive: false }
  return { text: '0.0%', positive: null }
}

function marginBadgeClass(rate: number): string {
  if (rate >= 0.35) return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (rate >= 0.2) return 'bg-blue-50 text-blue-700 border-blue-200'
  if (rate >= 0.05) return 'bg-amber-50 text-amber-700 border-amber-200'
  return 'bg-rose-50 text-rose-700 border-rose-200'
}

function gradeBadgeClass(grade: ContributionGrade): string {
  switch (grade) {
    case 'S':
      return 'bg-violet-100 text-violet-800 border-violet-300'
    case 'A':
      return 'bg-emerald-100 text-emerald-800 border-emerald-300'
    case 'B':
      return 'bg-blue-100 text-blue-800 border-blue-300'
    case 'C':
      return 'bg-sky-50 text-sky-700 border-sky-200'
    case 'D':
      return 'bg-slate-100 text-slate-700 border-slate-300'
    case 'N':
      return 'bg-amber-100 text-amber-800 border-amber-300'
    default:
      return 'bg-muted text-muted-foreground border-border'
  }
}

const GROUP_COLORS: Record<SalesChannelGroup, { bar: string; dot: string; label: string }> = {
  B2B: { bar: 'bg-indigo-600', dot: 'bg-indigo-600', label: 'B2B 도매' },
  SPECIAL: { bar: 'bg-amber-500', dot: 'bg-amber-500', label: '특수몰' },
  B2C: { bar: 'bg-emerald-600', dot: 'bg-emerald-600', label: 'B2C 오픈마켓·종합몰' },
}

const ENTITY_META: Record<
  SalesOwnerEntityKey,
  { tabLabel: string; shortLabel: string; badgeClass: string; activeTabClass: string }
> = {
  all: {
    tabLabel: '① 종합 전체 (테이포프+벨로드)',
    shortLabel: '종합 전체',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-200',
    activeTabClass: 'border-indigo-600 bg-indigo-600 text-white shadow-xs',
  },
  tapeoff: {
    tabLabel: '② 테이포프 (법인)',
    shortLabel: '테이포프 (법인)',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    activeTabClass: 'border-indigo-700 bg-indigo-700 text-white shadow-xs',
  },
  belload: {
    tabLabel: '③ 벨로드 (개인)',
    shortLabel: '벨로드 (개인)',
    badgeClass: 'bg-teal-50 text-teal-700 border-teal-200',
    activeTabClass: 'border-teal-600 bg-teal-600 text-white shadow-xs',
  },
}

export function SalesReportDashboard({
  initialData,
  initialEntity = 'all',
}: {
  initialData: SalesReportDetailResponse | null
  initialEntity?: SalesOwnerEntityKey
}) {
  const [data, setData] = useState<SalesReportDetailResponse | null>(initialData)
  const [periodMode, setPeriodMode] = useState<SalesReportPeriodMode>(
    initialData?.periodMode ?? 'monthly',
  )
  const [lastMonthlyMonth, setLastMonthlyMonth] = useState<string>(
    initialData?.snapshot.reportMonth ?? '2026-12',
  )
  const [activeEntity, setActiveEntity] = useState<SalesOwnerEntityKey>(
    initialData?.entityFilter ?? initialEntity,
  )
  const [loadingSwitch, setLoadingSwitch] = useState(false)
  const [activeTab, setActiveTab] = useState<DashboardTab>('all')
  const [channelSort, setChannelSort] = useState<ChannelSortKey>('confirmedSales')
  const [hideZeroSites, setHideZeroSites] = useState(true)
  const [onlyShippingDeficit, setOnlyShippingDeficit] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<SalesChannelGroup, boolean>>({
    B2B: false,
    SPECIAL: false,
    B2C: false,
  })
  const channelSectionRef = useRef<HTMLElement | null>(null)

  // SKU tab state
  const [skuFilter, setSkuFilter] = useState<SkuGradeFilter>('all')
  const [skuSearch, setSkuSearch] = useState('')
  const [skuSort, setSkuSort] = useState<SkuSortKey>('sales')

  // Upload modal state
  const [showUploadModal, setShowUploadModal] = useState(false)
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploadIncludeHistory, setUploadIncludeHistory] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null)

  // Live aggregate modal state
  const [showLiveModal, setShowLiveModal] = useState(false)
  const [liveLoading, setLiveLoading] = useState(false)
  const [liveSaving, setLiveSaving] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [liveResult, setLiveResult] = useState<{
    stats: {
      inputOrders: number
      excludedCancelled: number
      dedupedDuplicates: number
      includedOrders: number
      zeroAmountRecoveredOrders: number
    }
    snapshot: SalesReportSnapshotInput
    grandTotal: SalesGroupSubtotal
  } | null>(null)

  const [hoveredMonth, setHoveredMonth] = useState<SalesReportMonthlyHistoryInput | null>(null)

  function syncBrowserUrl(params: {
    mode: SalesReportPeriodMode
    year?: string
    month?: string
    snapshotKey?: string
    entity: SalesOwnerEntityKey
  }) {
    if (typeof window === 'undefined') return
    const qs = new URLSearchParams()
    if (params.mode === 'annual') {
      qs.set('mode', 'annual')
      qs.set('year', params.year ?? '2026')
    } else {
      if (params.month) qs.set('month', params.month)
      if (params.snapshotKey) qs.set('snapshot', params.snapshotKey)
    }
    if (params.entity !== 'all') qs.set('entity', params.entity)
    const nextUrl = `/analytics/sales-report?${qs.toString()}`
    window.history.replaceState(null, '', nextUrl)
  }

  async function loadSnapshot(month: string, snapshotKey?: string) {
    setLoadingSwitch(true)
    try {
      const qs = new URLSearchParams({ month })
      if (snapshotKey) qs.set('snapshotKey', snapshotKey)
      const res = await fetch(`/api/analytics/sales-report?${qs.toString()}`, {
        cache: 'no-store',
      })
      const json = (await res.json()) as { ok?: boolean; detail?: SalesReportDetailResponse | null }
      if (res.ok && json.detail) {
        setData(json.detail)
        setPeriodMode('monthly')
        setLastMonthlyMonth(json.detail.snapshot.reportMonth)
        syncBrowserUrl({
          mode: 'monthly',
          month: json.detail.snapshot.reportMonth,
          snapshotKey: json.detail.snapshot.snapshotKey,
          entity: activeEntity,
        })
      }
    } finally {
      setLoadingSwitch(false)
    }
  }

  async function loadAnnualReport(year = '2026') {
    setLoadingSwitch(true)
    try {
      const qs = new URLSearchParams({ mode: 'annual', year })
      const res = await fetch(`/api/analytics/sales-report?${qs.toString()}`, {
        cache: 'no-store',
      })
      const json = (await res.json()) as { ok?: boolean; detail?: SalesReportDetailResponse | null }
      if (res.ok && json.detail) {
        setData(json.detail)
        setPeriodMode('annual')
        syncBrowserUrl({
          mode: 'annual',
          year,
          entity: activeEntity,
        })
      }
    } finally {
      setLoadingSwitch(false)
    }
  }

  function handleSelectEntity(nextEntity: SalesOwnerEntityKey) {
    setActiveEntity(nextEntity)
    syncBrowserUrl({
      mode: periodMode,
      year: data?.reportYear ?? '2026',
      month: data?.snapshot.reportMonth,
      snapshotKey: periodMode === 'monthly' ? data?.snapshot.snapshotKey : undefined,
      entity: nextEntity,
    })
  }

  async function handleExcelUpload(e: React.FormEvent) {
    e.preventDefault()
    if (!uploadFile) {
      setUploadError('업로드할 (보고) 엑셀 파일을 선택해주세요.')
      return
    }
    setUploading(true)
    setUploadError(null)
    setUploadSuccess(null)
    try {
      const fd = new FormData()
      fd.append('file', uploadFile)
      fd.append('isDefault', 'true')
      fd.append('includeHistory', uploadIncludeHistory ? 'true' : 'false')
      const res = await fetch('/api/analytics/sales-report/import-excel', {
        method: 'POST',
        body: fd,
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        sheetCount?: number
        reportMonth?: string
        detail?: SalesReportDetailResponse | null
      }
      if (!res.ok || !json.ok) {
        setUploadError(json.error ?? '엑셀 업로드에 실패했습니다.')
        return
      }
      if (json.detail) {
        setData(json.detail)
        setPeriodMode('monthly')
        setLastMonthlyMonth(json.detail.snapshot.reportMonth)
      }
      setUploadSuccess(
        `${json.reportMonth ?? ''} 매출보고 (${json.sheetCount ?? 19}개 시트 분석) 동기화가 완료되었습니다.`,
      )
      setUploadFile(null)
    } catch {
      setUploadError('네트워크 오류가 발생했습니다.')
    } finally {
      setUploading(false)
    }
  }

  async function runLiveAggregate(save = false) {
    const targetMonth =
      periodMode === 'monthly'
        ? (data?.snapshot.reportMonth ?? new Date().toISOString().slice(0, 7))
        : lastMonthlyMonth
    if (save) setLiveSaving(true)
    else setLiveLoading(true)
    setLiveError(null)
    try {
      const res = await fetch(
        save
          ? '/api/analytics/sales-report/live-aggregate'
          : `/api/analytics/sales-report/live-aggregate?month=${encodeURIComponent(targetMonth)}`,
        save
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ month: targetMonth, save: true }),
            }
          : { cache: 'no-store' },
      )
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        saved?: boolean
        stats?: {
          inputOrders: number
          excludedCancelled: number
          dedupedDuplicates: number
          includedOrders: number
          zeroAmountRecoveredOrders: number
        }
        snapshot?: SalesReportSnapshotInput
        grandTotal?: SalesGroupSubtotal
      }
      if (!res.ok || !json.ok || !json.snapshot || !json.stats || !json.grandTotal) {
        setLiveError(json.error ?? '실시간 집계 중 오류가 발생했습니다.')
        return
      }
      setLiveResult({
        stats: json.stats,
        snapshot: json.snapshot,
        grandTotal: json.grandTotal,
      })
      if (json.saved) {
        await loadSnapshot(targetMonth, json.snapshot.snapshotKey)
      }
    } catch {
      setLiveError('실시간 집계 요청 중 오류가 발생했습니다.')
    } finally {
      setLiveLoading(false)
      setLiveSaving(false)
    }
  }

  const snapshot = data?.snapshot ?? null
  const isAnnual = periodMode === 'annual'
  const reportYear = data?.reportYear ?? snapshot?.reportMonth.slice(0, 4) ?? '2026'

  // Compute full entity breakdown (all / tapeoff / belload) for the top tabs & annual entity card
  const entitySummary = useMemo(() => {
    if (!data) return null
    if (data.entitySummary) return data.entitySummary
    return computeEntityBreakdown(data.channels)
  }, [data])

  // Channels filtered by selected business entity
  const entityChannels = useMemo(() => {
    if (!data) return []
    return filterChannelsByEntity(data.channels, activeEntity)
  }, [data, activeEntity])

  // Group subtotals & Grand Total recalculated for selected entity
  const { viewGroupSubtotals, viewGrandTotal } = useMemo(() => {
    if (!data) {
      return {
        viewGroupSubtotals: null,
        viewGrandTotal: null,
      }
    }
    if (activeEntity === 'all') {
      return {
        viewGroupSubtotals: data.groupSubtotals,
        viewGrandTotal: data.grandTotal,
      }
    }
    const { groupSubtotals, grandTotal } = computeGroupSubtotalsAndTotal(entityChannels)
    return {
      viewGroupSubtotals: groupSubtotals,
      viewGrandTotal: grandTotal,
    }
  }, [data, activeEntity, entityChannels])

  // Shipping P&L Bridge metrics + Margin Erosion Alerts for selected entity & period
  const viewShippingPnl = useMemo(() => {
    if (!viewGrandTotal) return null
    return computeShippingPnlMetrics(viewGrandTotal)
  }, [viewGrandTotal])

  const viewShippingAlerts = useMemo(
    () => getChannelShippingAlerts(entityChannels),
    [entityChannels],
  )

  const shippingDeficitChannelCount = viewShippingAlerts.length

  const sortedChannelsByGroup = useMemo(() => {
    const grouped: Record<SalesChannelGroup, SalesReportChannelRowInput[]> = {
      B2B: [],
      SPECIAL: [],
      B2C: [],
    }
    if (!data) return grouped

    const sortFn = (a: SalesReportChannelRowInput, b: SalesReportChannelRowInput) => {
      switch (channelSort) {
        case 'expectedSettlement':
          return b.expectedSettlementKrw - a.expectedSettlementKrw
        case 'grossProfit':
          return b.grossProfitKrw - a.grossProfitKrw
        case 'grossProfitRate':
          return b.grossProfitRate - a.grossProfitRate
        case 'shippingDeficit':
          return getChannelRowNetShippingPnl(a) - getChannelRowNetShippingPnl(b)
        default:
          return b.confirmedSalesKrw - a.confirmedSalesKrw
      }
    }

    for (const row of entityChannels) {
      if (hideZeroSites && row.confirmedSalesKrw <= 0 && (row.prevMonthSalesKrw ?? 0) <= 0) {
        continue
      }
      if (onlyShippingDeficit) {
        const alert = classifyChannelShippingAlert(row)
        if (alert.alertType === 'none') continue
      }
      grouped[row.channelGroup].push(row)
    }
    grouped.B2B.sort(sortFn)
    grouped.SPECIAL.sort(sortFn)
    grouped.B2C.sort(sortFn)
    return grouped
  }, [data, entityChannels, channelSort, hideZeroSites, onlyShippingDeficit])

  const hiddenZeroCount = useMemo(() => {
    return entityChannels.filter(
      (r) => r.confirmedSalesKrw <= 0 && (r.prevMonthSalesKrw ?? 0) <= 0,
    ).length
  }, [entityChannels])

  const top10Platforms = useMemo(() => {
    return [...entityChannels]
      .filter((c) => !c.excludedFromSubtotal && c.confirmedSalesKrw > 0)
      .sort((a, b) => b.confirmedSalesKrw - a.confirmedSalesKrw)
      .slice(0, 10)
  }, [entityChannels])

  const filteredSkus = useMemo(() => {
    if (!data) return []
    const q = skuSearch.trim().toLowerCase()
    const list = data.skus.filter((item) => {
      if (
        skuFilter === 'top_sa' &&
        item.contributionGrade !== 'S' &&
        item.contributionGrade !== 'A'
      ) {
        return false
      }
      if (skuFilter === 'bc' && item.contributionGrade !== 'B' && item.contributionGrade !== 'C') {
        return false
      }
      if (
        skuFilter === 'alert' &&
        item.marginAlert !== 'negative' &&
        item.marginAlert !== 'low'
      ) {
        return false
      }
      if (q) {
        const hay = `${item.sku} ${item.productName} ${item.optionName ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    list.sort((a, b) => {
      switch (skuSort) {
        case 'profit':
          return b.netProfitKrw - a.netProfitKrw
        case 'profitRateAsc':
          return a.profitRate - b.profitRate
        case 'quantity':
          return b.quantity - a.quantity
        default:
          return b.salesKrw - a.salesKrw
      }
    })
    return list
  }, [data, skuFilter, skuSearch, skuSort])

  const combinedDelta =
    !isAnnual && activeEntity === 'all'
      ? ((snapshot?.metadata?.combinedDelta ?? null) as {
          baseSnapshotKey?: string
          basePeriodEnd?: string
          baseConfirmedSalesKrw?: number
          baseGrossProfitKrw?: number
          addedConfirmedSalesKrw?: number
          addedGrossProfitKrw?: number
          addedOrdersCount?: number
          dedupedCount?: number
          cancelledExcludedCount?: number
          nasOnlyOrdersCount?: number
          saasOrdersCount?: number
        } | null)
      : null

  if (!data || !snapshot || !viewGroupSubtotals || !viewGrandTotal || !viewShippingPnl) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">월별 매출보고 · 손익 분석</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              19개 시트 매출정리 산식 기반 경영진 통합 대시보드
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Upload className="size-4" />
              엑셀((보고) 양식) 업로드 동기화
            </button>
          </div>
        </div>
        <div className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed bg-card p-8 text-center">
          <FileSpreadsheet className="size-10 text-muted-foreground" />
          <h2 className="mt-3 text-base font-semibold">아직 적재된 매출보고 스냅샷이 없습니다</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            우측 상단의 엑셀 업로드 버튼으로 `(보고) YYYY.MM.DD_YYYY.MM.DD.xlsx` 파일을 올리거나,
            봇 동기화 API로 월별 매출 데이터를 적재하면 즉시 대시보드가 활성화됩니다.
          </p>
        </div>
        {showUploadModal && renderUploadModal()}
      </div>
    )
  }

  // Active KPI values (entity-aware and period-aware)
  const useSnapshotDirectly = !isAnnual && activeEntity === 'all'
  const kpiConfirmedSales = useSnapshotDirectly
    ? snapshot.confirmedSalesKrw
    : viewGrandTotal.confirmedSalesKrw
  const kpiPureProductSales =
    viewGrandTotal.generalSalesKrw +
    viewGrandTotal.alwaysEventSalesKrw +
    viewGrandTotal.eventSalesKrw
  const kpiProjectedSales = useSnapshotDirectly
    ? snapshot.projectedMonthSalesKrw
    : viewGrandTotal.projectedMonthSalesKrw
  const kpiExpectedSettlement = useSnapshotDirectly
    ? snapshot.expectedSettlementKrw
    : viewGrandTotal.expectedSettlementKrw
  const kpiPlatformFee = useSnapshotDirectly
    ? snapshot.platformFeeKrw
    : viewGrandTotal.platformFeeKrw
  const kpiProjectedSettlement = useSnapshotDirectly
    ? snapshot.projectedSettlementKrw
    : viewGrandTotal.expectedSettlementKrw
  const kpiProductCost = useSnapshotDirectly
    ? snapshot.productCostKrw
    : viewGrandTotal.productCostKrw
  const kpiVatNet = useSnapshotDirectly ? snapshot.vatNetKrw : viewGrandTotal.vatNetKrw
  const kpiParcelCount = useSnapshotDirectly ? snapshot.parcelCount : viewGrandTotal.parcelCount
  const kpiGrossProfit = useSnapshotDirectly
    ? snapshot.grossProfitKrw
    : viewGrandTotal.grossProfitKrw
  const kpiGrossProfitRate = useSnapshotDirectly
    ? snapshot.grossProfitRate
    : viewGrandTotal.grossProfitRate
  const kpiProfitExclShipping = useSnapshotDirectly
    ? snapshot.profitExclShippingKrw
    : viewGrandTotal.profitExclShippingKrw
  const kpiProfitRateExclShipping = useSnapshotDirectly
    ? snapshot.profitRateExclShipping
    : viewGrandTotal.profitRateExclShipping

  // Entity-aware prevMonth comparison for single-month sub-entity views
  const entitySeries = data.annualMonthlyEntitySeries ?? []
  const currentMonthIdx = entitySeries.findIndex((p) => p.reportMonth === snapshot.reportMonth)
  const prevMonthEntitySales =
    !isAnnual && activeEntity !== 'all' && currentMonthIdx > 0
      ? activeEntity === 'belload'
        ? entitySeries[currentMonthIdx - 1].belloadSalesKrw
        : entitySeries[currentMonthIdx - 1].tapeoffSalesKrw
      : null

  const prevMoMDelta = formatSignedDeltaPct(
    kpiConfirmedSales,
    useSnapshotDirectly ? snapshot.prevMonthTotalSalesKrw : prevMonthEntitySales,
  )
  const prevSamePeriodDelta = formatSignedDeltaPct(
    kpiConfirmedSales,
    useSnapshotDirectly ? snapshot.prevMonthSamePeriodKrw : prevMonthEntitySales,
  )
  const prev2SamePeriodDelta = formatSignedDeltaPct(
    kpiConfirmedSales,
    useSnapshotDirectly ? snapshot.prev2MonthSamePeriodKrw : null,
  )
  const nonSpecialSales =
    viewGroupSubtotals.B2B.confirmedSalesKrw + viewGroupSubtotals.B2C.confirmedSalesKrw
  const nonSpecialGrowth = formatSignedDeltaPct(
    useSnapshotDirectly
      ? (snapshot.projectedNonSpecialSalesKrw ?? nonSpecialSales)
      : nonSpecialSales,
    useSnapshotDirectly ? snapshot.prevMonthNonSpecialSalesKrw : null,
  )
  const settlementRatio = safeDiv(kpiExpectedSettlement, kpiConfirmedSales)
  const includedMonthsCount = data.includedMonths?.length ?? (isAnnual ? entitySeries.length : 1)
  const annualAvgMonthlySales =
    isAnnual && includedMonthsCount > 0 ? kpiConfirmedSales / includedMonthsCount : 0

  const visibleGroups: SalesChannelGroup[] =
    activeTab === 'B2B'
      ? ['B2B']
      : activeTab === 'SPECIAL'
        ? ['SPECIAL']
        : activeTab === 'B2C'
          ? ['B2C']
          : ['B2B', 'SPECIAL', 'B2C']

  const useEntityChart =
    entitySeries.length > 0 && (isAnnual || activeEntity !== 'all')

  const periodLabel = isAnnual
    ? `${reportYear}년 연간 누계 (${includedMonthsCount}개월)`
    : `${snapshot.reportMonth.slice(0, 4)}년 ${Number(snapshot.reportMonth.slice(5, 7))}월 (${snapshot.periodStart} ~ ${snapshot.periodEnd})`

  function toggleGroup(group: SalesChannelGroup) {
    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))
  }

  function handleToggleDeficitFromAlert() {
    setOnlyShippingDeficit((prev) => {
      const next = !prev
      if (next) {
        if (activeTab === 'skus') setActiveTab('all')
        setChannelSort('shippingDeficit')
        channelSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      return next
    })
  }

  function renderUploadModal() {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        role="dialog"
        aria-modal="true"
        aria-label="엑셀 매출보고 업로드"
      >
        <div className="w-full max-w-lg rounded-xl border bg-background p-6 shadow-xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="size-5 text-primary" />
              <h2 className="text-lg font-semibold">엑셀((보고) 양식) 업로드 동기화</h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowUploadModal(false)
                setUploadError(null)
                setUploadSuccess(null)
              }}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="size-4" />
            </button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            NAS 19개 시트 `(보고) YYYY.MM.DD_YYYY.MM.DD.xlsx` 파일을 업로드하면 서버에서 매출보고·
            부가세 보정·품목별 기여도 산식을 자동 파싱해 스냅샷을 갱신합니다. 고객 개인정보는 절대
            저장되지 않습니다.
          </p>
          <form onSubmit={handleExcelUpload} className="mt-4 space-y-4">
            <div className="rounded-lg border border-dashed p-4">
              <input
                type="file"
                accept=".xlsx,.xlsm"
                onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-primary-foreground hover:file:bg-primary/90"
              />
              {uploadFile && (
                <p className="mt-2 text-xs text-muted-foreground">
                  선택된 파일:{' '}
                  <span className="font-medium text-foreground">{uploadFile.name}</span>
                </p>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={uploadIncludeHistory}
                onChange={(e) => setUploadIncludeHistory(e.target.checked)}
                className="size-4 rounded border"
              />
              <span>`(참고)월별 매출` 시트의 월별 역사 매출 추이도 함께 동기화</span>
            </label>
            {uploadError && (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {uploadError}
              </div>
            )}
            {uploadSuccess && (
              <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                <CheckCircle2 className="size-4 shrink-0" />
                <span>{uploadSuccess}</span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="h-9 rounded-md border px-4 text-sm font-medium hover:bg-muted"
              >
                닫기
              </button>
              <button
                type="submit"
                disabled={uploading || !uploadFile}
                className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Upload className="size-4" />
                )}
                {uploading ? '19개 시트 분석 중...' : '업로드 및 동기화'}
              </button>
            </div>
          </form>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 pb-10">
      <AnalyticsHubNav active="sales-report" />
      {/* 1. Top Header & Period Mode + Business Entity Filter Control Bar */}
      <header className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <BarChart3 className="size-5 text-primary" />
              <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
                월별 매출보고 · 손익 분석 대시보드
              </h1>
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                  isAnnual
                    ? 'border-violet-200 bg-violet-50 text-violet-700'
                    : snapshot.snapshotType === 'final_combined'
                      ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                      : snapshot.snapshotType === 'live_aggregate'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                {isAnnual
                  ? `${reportYear} 연간 누계 (${includedMonthsCount}개월)`
                  : snapshot.snapshotType === 'final_combined'
                    ? '최종 마감 통합 분석'
                    : snapshot.snapshotType === 'live_aggregate'
                      ? 'SaaS 실시간 집계'
                      : '엑셀 확정 보고본'}
              </span>
              {activeEntity !== 'all' && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${ENTITY_META[activeEntity].badgeClass}`}
                >
                  <Building2 className="size-3" />
                  {ENTITY_META[activeEntity].shortLabel} 필터 적용 중
                </span>
              )}
              {loadingSwitch && <Loader2 className="size-4 animate-spin text-primary" />}
            </div>
            <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
              {snapshot.title} · 집계기간 {snapshot.periodStart} ~ {snapshot.periodEnd} (기준일{' '}
              {snapshot.asOfDate})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Period Mode Toggle: Single Month vs 2026 Annual */}
            <div
              className="inline-flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs font-semibold"
              role="group"
              aria-label="조회 기간 모드 전환"
            >
              <button
                type="button"
                aria-pressed={!isAnnual}
                onClick={() => {
                  if (isAnnual) loadSnapshot(lastMonthlyMonth)
                }}
                className={`rounded-md px-3 py-1.5 transition-colors ${
                  !isAnnual
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                단일 월 보기
              </button>
              <button
                type="button"
                aria-pressed={isAnnual}
                onClick={() => {
                  if (!isAnnual) loadAnnualReport('2026')
                }}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 transition-colors ${
                  isAnnual
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <CalendarRange className="size-3.5" />
                2026 연간(1~12월) 누계 보기
              </button>
            </div>

            {!isAnnual && (
              <select
                aria-label="조회 연월 선택"
                value={snapshot.reportMonth}
                onChange={(e) => loadSnapshot(e.target.value)}
                className="h-9 rounded-md border bg-background px-3 text-sm font-medium"
              >
                {data.availableMonths.map((ym) => (
                  <option key={ym} value={ym}>
                    {ym.slice(0, 4)}년 {Number(ym.slice(5, 7))}월
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-background px-3 text-xs font-medium hover:bg-muted sm:text-sm"
            >
              <Upload className="size-4 text-primary" />
              엑셀((보고) 양식) 업로드
            </button>

            <button
              type="button"
              onClick={() => {
                setShowLiveModal(true)
                runLiveAggregate(false)
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 sm:text-sm"
            >
              <RefreshCw className="size-4" />
              SaaS 실시간 자동 집계
            </button>

            <Link
              href="/analytics"
              className="inline-flex h-9 items-center rounded-md border px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              상품 · 재고 판매분석
            </Link>
          </div>
        </div>

        {/* Business Entity One-Click Filter Tabs (Top Priority Control) */}
        <div className="mt-4 border-t pt-3.5">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <Building2 className="size-4 text-indigo-600" />
              <span>사업자 구분 필터:</span>
            </div>
            <div
              className="grid flex-1 gap-2 sm:grid-cols-3 lg:max-w-3xl"
              role="tablist"
              aria-label="사업자 구분 원클릭 필터"
            >
              {(['all', 'tapeoff', 'belload'] as const).map((entityKey) => {
                const active = activeEntity === entityKey
                const summary = entitySummary?.[entityKey]
                const meta = ENTITY_META[entityKey]
                return (
                  <button
                    key={entityKey}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleSelectEntity(entityKey)}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-all ${
                      active
                        ? meta.activeTabClass
                        : 'border-border bg-background text-foreground hover:bg-muted/60'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold">{meta.tabLabel}</div>
                      <div
                        className={`mt-0.5 text-[11px] tabular-nums ${
                          active ? 'text-white/85' : 'text-muted-foreground'
                        }`}
                      >
                        {summary
                          ? `활성 ${summary.activeChannelCount}개 채널 · 이익률 ${formatPct(summary.grossProfitRate, 1)}`
                          : ''}
                      </div>
                    </div>
                    {summary && (
                      <div className="shrink-0 text-right tabular-nums">
                        <div className="text-sm font-extrabold">
                          {formatEok(summary.confirmedSalesKrw)}
                        </div>
                        {entityKey !== 'all' && (
                          <div
                            className={`text-[10px] font-semibold ${
                              active ? 'text-white/80' : 'text-muted-foreground'
                            }`}
                          >
                            비중 {formatPct(summary.salesShare, 1)}
                          </div>
                        )}
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* One-click Snapshot Switcher (single-month mode only) */}
        {!isAnnual && data.availableSnapshotsForMonth.length > 1 && (
          <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t pt-3">
            <span className="text-xs font-medium text-muted-foreground">스냅샷 전환 비교:</span>
            {data.availableSnapshotsForMonth.map((snap) => {
              const active = snap.snapshotKey === snapshot.snapshotKey
              return (
                <button
                  key={snap.snapshotKey}
                  type="button"
                  onClick={() => loadSnapshot(snap.reportMonth, snap.snapshotKey)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                      : 'border-border bg-background text-foreground hover:bg-muted'
                  }`}
                >
                  <span>{snap.title}</span>
                  <span className={active ? 'text-primary-foreground/80' : 'text-muted-foreground'}>
                    ({formatEok(snap.confirmedSalesKrw)})
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </header>

      {/* Annual Entity Share Summary Banner (Annual Mode) */}
      {isAnnual && entitySummary && (
        <section
          className="rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 via-background to-teal-50/60 p-4 shadow-xs"
          aria-label="2026 연간 사업자별 매출 비중 요약"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-indigo-950">
                <CalendarRange className="size-4 text-indigo-600" />
                <span>
                  {reportYear}년 연간(1~12월) 사업자별 실적 구성 — 총{' '}
                  {formatEok(entitySummary.all.confirmedSalesKrw)} (
                  {formatWon(entitySummary.all.confirmedSalesKrw)})
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                각 월 대표 마감 스냅샷 {includedMonthsCount}개월분만 1회씩 합산(중복 스냅샷 차단) ·
                연간 매출총이익 {formatEok(entitySummary.all.grossProfitKrw)} (
                {formatPct(entitySummary.all.grossProfitRate, 2)})
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
              <div className="rounded-lg border border-indigo-200 bg-background px-3 py-1.5">
                <span className="text-[11px] font-medium text-indigo-700">테이포프 (법인)</span>
                <div className="font-extrabold text-indigo-950">
                  {formatEok(entitySummary.tapeoff.confirmedSalesKrw)}{' '}
                  <span className="text-[11px] font-semibold text-indigo-600">
                    ({formatPct(entitySummary.tapeoff.salesShare, 2)})
                  </span>
                </div>
                <div className="text-[10px] text-emerald-700">
                  이익 {formatEok(entitySummary.tapeoff.grossProfitKrw)} (
                  {formatPct(entitySummary.tapeoff.grossProfitRate, 2)})
                </div>
              </div>
              <div className="rounded-lg border border-teal-200 bg-background px-3 py-1.5">
                <span className="text-[11px] font-medium text-teal-700">벨로드 (개인)</span>
                <div className="font-extrabold text-teal-950">
                  {formatEok(entitySummary.belload.confirmedSalesKrw)}{' '}
                  <span className="text-[11px] font-semibold text-teal-600">
                    ({formatPct(entitySummary.belload.salesShare, 2)})
                  </span>
                </div>
                <div className="text-[10px] text-emerald-700">
                  이익 {formatEok(entitySummary.belload.grossProfitKrw)} (
                  {formatPct(entitySummary.belload.grossProfitRate, 2)})
                </div>
              </div>
            </div>
          </div>
          <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="bg-indigo-600 transition-all"
              style={{ width: `${Math.max(0, entitySummary.tapeoff.salesShare * 100)}%` }}
              title={`테이포프 ${formatPct(entitySummary.tapeoff.salesShare, 2)}`}
            />
            <div
              className="bg-teal-500 transition-all"
              style={{ width: `${Math.max(0, entitySummary.belload.salesShare * 100)}%` }}
              title={`벨로드 ${formatPct(entitySummary.belload.salesShare, 2)}`}
            />
          </div>
        </section>
      )}

      {/* Combined Dec 12/25 -> 12/31 Reconciliation Banner */}
      {combinedDelta && (
        <section className="rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 via-background to-emerald-50/60 p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-start gap-2.5">
              <Sparkles className="mt-0.5 size-5 shrink-0 text-indigo-600" />
              <div>
                <div className="text-sm font-semibold text-indigo-950">
                  12/25 엑셀 확정분 + 12/26~12/31 연말 6일 추가분 정밀 결합 완료
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  12/01~12/25 확정 {formatWon(combinedDelta.baseConfirmedSalesKrw ?? 0)} +
                  12/26~12/31 추가 {formatWon(combinedDelta.addedConfirmedSalesKrw ?? 0)} (SaaS{' '}
                  {krwFmt.format(combinedDelta.saasOrdersCount ?? 0)}건 + NAS 주문수집 보완{' '}
                  {krwFmt.format(combinedDelta.nasOnlyOrdersCount ?? 0)}건 · 중복{' '}
                  {krwFmt.format(combinedDelta.dedupedCount ?? 0)}건 / 취소{' '}
                  {krwFmt.format(combinedDelta.cancelledExcludedCount ?? 0)}건 제거)
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-3 text-xs">
              <div className="rounded-lg border bg-background px-3 py-1.5 text-right">
                <div className="text-[11px] text-muted-foreground">연말 6일 매출 증가폭</div>
                <div className="font-bold text-indigo-700 tabular-nums">
                  +{formatWon(combinedDelta.addedConfirmedSalesKrw ?? 0)}
                </div>
              </div>
              <div className="rounded-lg border bg-background px-3 py-1.5 text-right">
                <div className="text-[11px] text-muted-foreground">연말 6일 이익 증가폭</div>
                <div className="font-bold text-emerald-700 tabular-nums">
                  +{formatWon(combinedDelta.addedGrossProfitKrw ?? 0)}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 2. Executive Summary KPI Band (5 Cards — 100% entity & period reactive) */}
      <section className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-5" aria-label="핵심 경영 KPI">
        {/* Card 1: Confirmed / Final Sales */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>
              {isAnnual ? `${reportYear} 연간 총매출` : '총 확정·최종 매출 (배송비 포함)'}
            </span>
            <TrendingUp className="size-4 text-indigo-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              data-testid="kpi-total-sales"
              className="text-2xl font-extrabold tracking-tight tabular-nums"
            >
              {formatEok(kpiConfirmedSales)}
            </span>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {formatWon(kpiConfirmedSales)}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
            {!isAnnual && prevSamePeriodDelta.text !== '-' && (
              <span
                className={`inline-flex items-center rounded border px-1.5 py-0.5 font-medium tabular-nums ${
                  prevSamePeriodDelta.positive === true
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : prevSamePeriodDelta.positive === false
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-border bg-muted text-muted-foreground'
                }`}
              >
                전월 {useSnapshotDirectly ? '동기간 ' : ''}
                {prevSamePeriodDelta.text}
              </span>
            )}
            {!isAnnual && useSnapshotDirectly && snapshot.prev2MonthSamePeriodKrw != null && (
              <span
                className={`inline-flex items-center rounded border px-1.5 py-0.5 font-medium tabular-nums ${
                  prev2SamePeriodDelta.positive === true
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : prev2SamePeriodDelta.positive === false
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-border bg-muted text-muted-foreground'
                }`}
              >
                전전월 동기간 {prev2SamePeriodDelta.text}
              </span>
            )}
            {isAnnual && (
              <span className="inline-flex items-center rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700 tabular-nums">
                월평균 {formatEok(annualAvgMonthlySales)}
              </span>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between border-t pt-2 text-[11px] text-muted-foreground tabular-nums">
            <span>순수 상품매출</span>
            <span className="font-semibold text-foreground">{formatWon(kpiPureProductSales)}</span>
          </div>
        </div>

        {/* Card 2: Expected Settlement */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>{isAnnual ? '연간 예상 정산금' : '현 기준 예상 정산금'}</span>
            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 tabular-nums">
              정산율 {formatPct(settlementRatio)}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold tracking-tight tabular-nums">
              {formatEok(kpiExpectedSettlement)}
            </span>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {formatWon(kpiExpectedSettlement)}
            </span>
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-blue-600 transition-all"
              style={{ width: `${Math.min(100, Math.max(0, settlementRatio * 100))}%` }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
            <span>플랫폼 수수료 {formatEok(kpiPlatformFee)}</span>
            <span>
              {isAnnual
                ? `수수료율 ${formatPct(safeDiv(kpiPlatformFee, kpiConfirmedSales))}`
                : `마감예상 ${formatEok(kpiProjectedSettlement)}`}
            </span>
          </div>
        </div>

        {/* Card 3: Gross Profit & Margin Rate */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>매출 총 이익금 · 이익률</span>
            <span
              className={`rounded border px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${marginBadgeClass(kpiGrossProfitRate)}`}
            >
              {formatPct(kpiGrossProfitRate, 2)}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              data-testid="kpi-gross-profit"
              className="text-2xl font-extrabold tracking-tight text-emerald-700 tabular-nums"
            >
              {formatEok(kpiGrossProfit)}
            </span>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {formatWon(kpiGrossProfit)}
            </span>
          </div>
          <div className="mt-2 space-y-1 border-t pt-2 text-[11px] text-muted-foreground tabular-nums">
            <div className="flex items-center justify-between">
              <span>배송비 제외 이익 (U/V열)</span>
              <span className="font-semibold text-foreground">
                {formatEok(kpiProfitExclShipping)} ({formatPct(kpiProfitRateExclShipping, 2)})
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>
                원가 {formatEok(kpiProductCost)} · 부가세 {formatEok(kpiVatNet)}
              </span>
              <span>택배 {krwFmt.format(kpiParcelCount)}건</span>
            </div>
          </div>
        </div>

        {/* Card 4: Non-Special Growth (Monthly) OR Logistics Cost Summary (Annual) */}
        {isAnnual ? (
          <div className="rounded-xl border bg-card p-4 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>연간 실지출 물류비 · 배송비 수지</span>
              <Layers className="size-4 text-emerald-600" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className={`text-2xl font-extrabold tracking-tight tabular-nums ${
                  viewShippingPnl.netShippingPnlKrw >= 0 ? 'text-emerald-700' : 'text-rose-600'
                }`}
              >
                {viewShippingPnl.netShippingPnlKrw >= 0 ? '+' : ''}
                {formatEok(viewShippingPnl.netShippingPnlKrw)}
              </span>
              <span className="text-xs font-medium text-muted-foreground">순배송비 수지</span>
            </div>
            <div className="mt-2 space-y-1 border-t pt-2 text-[11px] text-muted-foreground tabular-nums">
              <div className="flex items-center justify-between">
                <span>받은 유상배송비 (+)</span>
                <span className="font-semibold text-emerald-700">
                  +{formatEok(viewShippingPnl.paidShippingKrw)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>실지출 택배+박스비 (-)</span>
                <span className="font-semibold text-rose-600">
                  -{formatEok(viewShippingPnl.totalLogisticsCostKrw)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>건당 평균 택배비</span>
                <span className="font-medium text-foreground">
                  ₩{krwFmt.format(Math.round(viewShippingPnl.avgShippingCostPerParcelKrw))}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border bg-card p-4 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>일반채널(B2B+B2C) 현황</span>
              <Layers className="size-4 text-emerald-600" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className={`text-2xl font-extrabold tracking-tight tabular-nums ${
                  useSnapshotDirectly
                    ? nonSpecialGrowth.positive === true
                      ? 'text-emerald-700'
                      : nonSpecialGrowth.positive === false
                        ? 'text-rose-600'
                        : 'text-foreground'
                    : 'text-foreground'
                }`}
              >
                {useSnapshotDirectly ? nonSpecialGrowth.text : formatEok(nonSpecialSales)}
              </span>
            </div>
            <div className="mt-2 space-y-1 border-t pt-2 text-[11px] text-muted-foreground tabular-nums">
              <div className="flex items-center justify-between">
                <span>{useSnapshotDirectly ? '전월 특수몰 제외' : '당월 일반채널 매출'}</span>
                <span className="font-medium text-foreground">
                  {useSnapshotDirectly
                    ? snapshot.prevMonthNonSpecialSalesKrw != null
                      ? formatEok(snapshot.prevMonthNonSpecialSalesKrw)
                      : '-'
                    : formatWon(nonSpecialSales)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>당월 특수몰 제외</span>
                <span className="font-semibold text-foreground">
                  {formatEok(
                    useSnapshotDirectly
                      ? (snapshot.projectedNonSpecialSalesKrw ?? nonSpecialSales)
                      : nonSpecialSales,
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>
                  전월 총매출 대비 (
                  {formatEok(
                    (useSnapshotDirectly
                      ? snapshot.prevMonthTotalSalesKrw
                      : prevMonthEntitySales) ?? 0,
                  )}
                  )
                </span>
                <span className="font-medium text-foreground">{prevMoMDelta.text}</span>
              </div>
            </div>
          </div>
        )}

        {/* Card 5: Month Progress (Monthly) OR Annual Coverage (Annual) */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>{isAnnual ? `${reportYear} 연간 집계 커버리지` : '당월 진행률 (일반 · 로켓)'}</span>
            <Activity className="size-4 text-amber-600" />
          </div>
          {isAnnual ? (
            <div className="mt-2.5 space-y-2.5">
              <div>
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="font-medium">월별 마감 반영</span>
                  <span className="font-bold text-indigo-700">{includedMonthsCount}/12개월</span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-indigo-600"
                    style={{ width: `${Math.min(100, (includedMonthsCount / 12) * 100)}%` }}
                  />
                </div>
              </div>
              <div className="space-y-1 border-t pt-2 text-[11px] text-muted-foreground tabular-nums">
                <div className="flex items-center justify-between">
                  <span>활성 판매 채널</span>
                  <span className="font-semibold text-foreground">
                    {entitySummary?.[activeEntity]?.activeChannelCount ?? 0}개 사이트
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>연간 누적 출고 SKU</span>
                  <span className="font-semibold text-foreground">
                    {krwFmt.format(data.skuSummary.activeSkus)}종
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>배송비 적자 주의 채널</span>
                  <span className="font-semibold text-rose-600">
                    {shippingDeficitChannelCount}개 채널
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-2.5 space-y-3">
              <div>
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="font-medium">일반 일수 진행률</span>
                  <span className="font-bold text-indigo-700">
                    {snapshot.progressDays}/{snapshot.monthTotalDays}일 (
                    {formatPct(snapshot.generalProgressRate)})
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-indigo-600"
                    style={{
                      width: `${Math.min(100, Math.max(0, snapshot.generalProgressRate * 100))}%`,
                    }}
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="font-medium">쿠팡 로켓 정산 회차</span>
                  <span className="font-bold text-amber-700">
                    {snapshot.coupangRocketRoundsDone}/{snapshot.coupangRocketRoundsTotal}회 (
                    {formatPct(snapshot.coupangProgressRate)})
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-amber-500"
                    style={{
                      width: `${Math.min(100, Math.max(0, snapshot.coupangProgressRate * 100))}%`,
                    }}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between border-t pt-1.5 text-[11px] text-muted-foreground tabular-nums">
                <span>당월 마감 예상</span>
                <span className="font-semibold text-foreground">
                  {formatEok(kpiProjectedSales)}
                </span>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 3. Shipping P&L Bridge & Free-Shipping Margin Erosion Alert Section */}
      <ShippingPnlSection
        metrics={viewShippingPnl}
        alerts={viewShippingAlerts}
        entityLabel={ENTITY_META[activeEntity].shortLabel}
        periodLabel={periodLabel}
        onlyDeficitActive={onlyShippingDeficit}
        onToggleDeficitFilter={handleToggleDeficitFromAlert}
      />

      {/* 4. Visual Charts & 3-Channel Mix Section */}
      <section className="grid gap-4 xl:grid-cols-12">
        {/* 3-Group Channel Share: Sales vs Gross Profit */}
        <div className="rounded-xl border bg-card p-5 shadow-xs xl:col-span-4">
          <h2 className="text-base font-semibold">
            3대 채널 비중 (매출 vs 실이익)
            {activeEntity !== 'all' && (
              <span className="ml-1.5 text-xs font-medium text-muted-foreground">
                · {ENTITY_META[activeEntity].shortLabel}
              </span>
            )}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            외형 매출 기여도와 순수 매출총이익 기여도를 나란히 비교합니다.
          </p>

          <div className="mt-4 space-y-4">
            {/* Stacked Bar: Sales Share */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs font-medium">
                <span>확정 매출 비중</span>
                <span className="text-muted-foreground tabular-nums">
                  {formatWon(viewGrandTotal.confirmedSalesKrw)}
                </span>
              </div>
              <div className="flex h-5 w-full overflow-hidden rounded-md bg-muted">
                {(['B2B', 'SPECIAL', 'B2C'] as const).map((g) => {
                  const pct = Math.max(0, viewGroupSubtotals[g].salesShare * 100)
                  return (
                    <div
                      key={g}
                      className={`${GROUP_COLORS[g].bar} flex items-center justify-center text-[10px] font-bold text-white transition-all`}
                      style={{ width: `${pct}%` }}
                      title={`${GROUP_COLORS[g].label} 매출 비중 ${pct.toFixed(1)}%`}
                    >
                      {pct >= 12 ? `${pct.toFixed(0)}%` : ''}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Stacked Bar: Profit Share */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs font-medium">
                <span>매출 총 이익 비중</span>
                <span className="text-muted-foreground tabular-nums">
                  {formatWon(viewGrandTotal.grossProfitKrw)}
                </span>
              </div>
              <div className="flex h-5 w-full overflow-hidden rounded-md bg-muted">
                {(['B2B', 'SPECIAL', 'B2C'] as const).map((g) => {
                  const pct = Math.max(0, viewGroupSubtotals[g].profitShare * 100)
                  return (
                    <div
                      key={g}
                      className={`${GROUP_COLORS[g].bar} flex items-center justify-center text-[10px] font-bold text-white opacity-90 transition-all`}
                      style={{ width: `${pct}%` }}
                      title={`${GROUP_COLORS[g].label} 이익 비중 ${pct.toFixed(1)}%`}
                    >
                      {pct >= 12 ? `${pct.toFixed(0)}%` : ''}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Group Breakdown Cards */}
            <div className="space-y-2 pt-1">
              {(['B2B', 'SPECIAL', 'B2C'] as const).map((g) => {
                const sub = viewGroupSubtotals[g]
                return (
                  <div
                    key={g}
                    className="flex items-center justify-between rounded-lg border bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className={`size-2.5 rounded-full ${GROUP_COLORS[g].dot}`} />
                      <div>
                        <div className="font-semibold">{GROUP_COLORS[g].label}</div>
                        <div className="text-[11px] text-muted-foreground tabular-nums">
                          매출 {formatPct(sub.salesShare)} · 이익 {formatPct(sub.profitShare)}
                        </div>
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div className="font-bold">{formatEok(sub.confirmedSalesKrw)}</div>
                      <div className="text-[11px] text-emerald-700">
                        이익 {formatEok(sub.grossProfitKrw)} ({formatPct(sub.grossProfitRate)})
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {/* Monthly Trend Chart: 2026 Entity Stacked/Comparison OR 2025~2026 Full History */}
        <div className="rounded-xl border bg-card p-5 shadow-xs xl:col-span-5">
          {useEntityChart ? (
            <>
              <div>
                <h2 className="text-base font-semibold">
                  {reportYear}년 월별 테이포프 vs 벨로드 매출 · 이익률 추이
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {activeEntity === 'all'
                    ? '월별 법인(테이포프) · 개인(벨로드) 매출 스택과 전체 이익률 추이'
                    : `${ENTITY_META[activeEntity].shortLabel} 단독 월별 매출 및 이익률 추이`}
                </p>
              </div>
              <EntityMonthlyTrendChart
                series={entitySeries}
                activeEntity={activeEntity}
                activeMonth={isAnnual ? null : snapshot.reportMonth}
                onSelectMonth={(ym) => {
                  if (data.availableMonths.includes(ym)) loadSnapshot(ym)
                }}
              />
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold">월별 매출 · 이익률 추이 (2025~2026)</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    역사 월별 매출 시리즈와 2026년 12월 마감 추이를 한눈에 비교합니다.
                  </p>
                </div>
                {hoveredMonth && (
                  <div className="rounded-md border bg-muted/50 px-2.5 py-1 text-right text-xs tabular-nums">
                    <span className="font-semibold">{hoveredMonth.reportMonth}</span> ·{' '}
                    {formatEok(hoveredMonth.totalSalesKrw)}
                    {hoveredMonth.grossProfitRate != null && (
                      <span className="ml-1.5 text-emerald-700">
                        ({formatPct(hoveredMonth.grossProfitRate)})
                      </span>
                    )}
                  </div>
                )}
              </div>
              <MonthlyTrendChart
                history={data.monthlyHistory}
                activeMonth={snapshot.reportMonth}
                onHover={setHoveredMonth}
                onSelectMonth={(ym) => {
                  if (data.availableMonths.includes(ym)) loadSnapshot(ym)
                }}
              />
            </>
          )}
        </div>

        {/* Top 10 Platforms: Sales vs Margin Dual Bar */}
        <div className="rounded-xl border bg-card p-5 shadow-xs xl:col-span-3">
          <h2 className="text-base font-semibold">플랫폼 Top 10 매출 · 이익률</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {ENTITY_META[activeEntity].shortLabel} 기준 확정매출 상위 10개 사이트
          </p>
          <div className="mt-3 space-y-2.5">
            {top10Platforms.map((row) => {
              const maxSales = top10Platforms[0]?.confirmedSalesKrw || 1
              const widthPct = Math.max(4, (row.confirmedSalesKrw / maxSales) * 100)
              const entityKey = normalizeOwnerEntity(row)
              return (
                <div
                  key={`${entityKey}-${row.siteName}-${row.mallAccountId ?? ''}-${row.rowOrder}`}
                  className="space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex min-w-0 items-center gap-1">
                      {activeEntity === 'all' && entityKey === 'belload' && (
                        <span className="shrink-0 rounded bg-teal-100 px-1 text-[9px] font-bold text-teal-800">
                          벨로드
                        </span>
                      )}
                      <span className="truncate font-medium" title={row.siteName}>
                        {row.siteName}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                      <span className="font-semibold">{formatEok(row.confirmedSalesKrw)}</span>
                      <span
                        className={`rounded border px-1 py-0.2 text-[10px] font-semibold ${marginBadgeClass(row.grossProfitRate)}`}
                      >
                        {formatPct(row.grossProfitRate)}
                      </span>
                    </div>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full ${GROUP_COLORS[row.channelGroup].bar}`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                </div>
              )
            })}
            {top10Platforms.length === 0 && (
              <p className="py-10 text-center text-xs text-muted-foreground">
                표시할 플랫폼 데이터가 없습니다.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* 5. Interactive Channel P&L & SKU Contribution Tabs */}
      <section ref={channelSectionRef} className="rounded-xl border bg-card shadow-xs">
        <div className="flex flex-col gap-3 border-b p-4 xl:flex-row xl:items-center xl:justify-between">
          {/* Tab Buttons */}
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="매출 손익 상세 탭">
            {(
              [
                ['all', isAnnual ? '2026 연간 채널 순위' : '전체 채널 손익'],
                [
                  'B2B',
                  `B2B (${entityChannels.filter((c) => c.channelGroup === 'B2B' && c.confirmedSalesKrw > 0).length})`,
                ],
                [
                  'SPECIAL',
                  `특수몰 (${entityChannels.filter((c) => c.channelGroup === 'SPECIAL' && c.confirmedSalesKrw > 0).length})`,
                ],
                [
                  'B2C',
                  `B2C (${entityChannels.filter((c) => c.channelGroup === 'B2C' && c.confirmedSalesKrw > 0).length})`,
                ],
                [
                  'skus',
                  `${isAnnual ? '연간 ' : ''}품목별 기여도·마진 등급 (${krwFmt.format(data.skuSummary.activeSkus)})`,
                ],
              ] as Array<[DashboardTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors sm:text-sm ${
                  activeTab === key
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-foreground hover:bg-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Right Controls for Channel vs SKU Tab */}
          {activeTab !== 'skus' ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={onlyShippingDeficit}
                onClick={() => {
                  setOnlyShippingDeficit((prev) => {
                    const next = !prev
                    if (next) setChannelSort('shippingDeficit')
                    return next
                  })
                }}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  onlyShippingDeficit
                    ? 'border-rose-600 bg-rose-600 text-white'
                    : 'border-amber-300 bg-amber-50/70 text-amber-900 hover:bg-amber-100'
                }`}
              >
                <AlertTriangle className="size-3.5" />
                <span>배송비 적자·무배 잠식 채널만 보기 ({shippingDeficitChannelCount})</span>
              </button>

              <div className="flex flex-wrap items-center rounded-lg border bg-background p-0.5 text-xs">
                {(
                  [
                    ['confirmedSales', '확정매출순'],
                    ['expectedSettlement', '예상정산금순'],
                    ['grossProfit', '매출총이익순'],
                    ['grossProfitRate', '이익률순'],
                    ['shippingDeficit', '배송비 적자순'],
                  ] as Array<[ChannelSortKey, string]>
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setChannelSort(k)}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      channelSort === k
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={hideZeroSites}
                  onChange={(e) => setHideZeroSites(e.target.checked)}
                  className="size-3.5"
                />
                <span>0원 사이트 숨김 ({hiddenZeroCount})</span>
              </label>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={skuSearch}
                  onChange={(e) => setSkuSearch(e.target.value)}
                  placeholder="SKU 또는 상품명 검색"
                  className="h-8 w-52 rounded-md border bg-background pl-8 pr-3 text-xs"
                />
              </div>
              <select
                aria-label="품목 정렬"
                value={skuSort}
                onChange={(e) => setSkuSort(e.target.value as SkuSortKey)}
                className="h-8 rounded-md border bg-background px-2.5 text-xs font-medium"
              >
                <option value="sales">매출 높은순</option>
                <option value="profit">순이익 높은순</option>
                <option value="profitRateAsc">이익률 낮은순 (점검)</option>
                <option value="quantity">판매수량순</option>
              </select>
            </div>
          )}
        </div>

        {/* Tab Body */}
        {activeTab !== 'skus' ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1620px] table-fixed border-collapse text-xs">
              <colgroup>
                <col className="w-[260px]" />
                <col className="w-[120px]" />
                <col className="w-[110px]" />
                <col className="w-[125px]" />
                <col className="w-[145px]" />
                <col className="w-[115px]" />
                <col className="w-[150px]" />
                <col className="w-[115px]" />
                <col className="w-[110px]" />
                <col className="w-[90px]" />
                <col className="w-[120px]" />
                <col className="w-[120px]" />
              </colgroup>
              <thead className="bg-slate-100 text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                <tr className="border-b">
                  <th className="sticky left-0 z-20 border-r bg-slate-100 px-3 py-2.5 text-left align-middle font-semibold whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] dark:bg-slate-900">
                    사업자 · 유형 / 사이트명
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    순수 상품매출
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    받은 배송비(+)
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    총 확정매출
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    수수료 · 예상정산금
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    제품원가
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    실지출 물류비(-)
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    배송비 순손익
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    상품단독 이익률
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    총이익률
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    매출총이익금
                  </th>
                  <th className="px-2.5 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                    {isAnnual ? '활동 개월수' : '3개월평균 · 전월비'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleGroups.map((group) => {
                  const rows = sortedChannelsByGroup[group]
                  const sub = viewGroupSubtotals[group]
                  if (onlyShippingDeficit && rows.length === 0) return null
                  const collapsed = collapsedGroups[group]
                  return (
                    <ChannelGroupBlock
                      key={group}
                      group={group}
                      rows={rows}
                      subtotal={sub}
                      collapsed={collapsed}
                      isAnnual={isAnnual}
                      onToggle={() => toggleGroup(group)}
                    />
                  )
                })}

                {onlyShippingDeficit &&
                  visibleGroups.every((g) => sortedChannelsByGroup[g].length === 0) && (
                    <tr>
                      <td
                        colSpan={CHANNEL_TABLE_COL_COUNT}
                        className="px-4 py-10 text-center text-muted-foreground"
                      >
                        선택된 조건에서 배송비 적자·무배 잠식 채널이 없습니다.
                      </td>
                    </tr>
                  )}

                {/* Grand Total Row */}
                {activeTab === 'all' && !onlyShippingDeficit && (
                  <tr className="border-t-2 border-indigo-300 bg-indigo-50/70 font-bold dark:bg-indigo-950/30">
                    <td className="sticky left-0 z-10 border-r bg-indigo-50 px-3 py-3 text-left align-middle text-sm text-indigo-950 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] dark:bg-indigo-950 dark:text-indigo-100">
                      전체 합계 ({ENTITY_META[activeEntity].shortLabel})
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      {formatWon(
                        viewGrandTotal.generalSalesKrw +
                          viewGrandTotal.alwaysEventSalesKrw +
                          viewGrandTotal.eventSalesKrw,
                      )}
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle text-emerald-700 tabular-nums whitespace-nowrap">
                      +{formatWon(viewGrandTotal.paidShippingKrw)}
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle text-sm text-indigo-950 tabular-nums whitespace-nowrap dark:text-indigo-100">
                      {formatWon(viewGrandTotal.confirmedSalesKrw)}
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      <div className="text-blue-800 dark:text-blue-300">
                        {formatWon(viewGrandTotal.expectedSettlementKrw)}
                      </div>
                      <div className="text-[10px] font-normal text-muted-foreground">
                        수수료 {formatWon(viewGrandTotal.platformFeeKrw)}
                      </div>
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      {formatWon(viewGrandTotal.productCostKrw)}
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      <div>
                        {formatWon(
                          viewGrandTotal.actualShippingCostKrw + viewGrandTotal.boxCostKrw,
                        )}
                      </div>
                      <div className="text-[10px] font-normal text-muted-foreground">
                        {krwFmt.format(viewGrandTotal.parcelCount)}건 · 박스{' '}
                        {formatWon(viewGrandTotal.boxCostKrw)}
                      </div>
                    </td>
                    <td
                      className={`px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap ${
                        viewShippingPnl.netShippingPnlKrw >= 0
                          ? 'text-emerald-700'
                          : 'text-rose-600'
                      }`}
                    >
                      {formatSignedWon(viewShippingPnl.netShippingPnlKrw)}
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      <div className="font-bold">
                        {formatPct(viewGrandTotal.profitRateExclShipping, 2)}
                      </div>
                      <div className="text-[10px] font-normal text-muted-foreground">
                        {formatWon(viewGrandTotal.profitExclShippingKrw)}
                      </div>
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      <span
                        className={`inline-flex rounded border px-1.5 py-0.5 text-xs font-bold ${marginBadgeClass(viewGrandTotal.grossProfitRate)}`}
                      >
                        {formatPct(viewGrandTotal.grossProfitRate, 2)}
                      </span>
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle text-sm text-emerald-700 tabular-nums whitespace-nowrap">
                      {formatWon(viewGrandTotal.grossProfitKrw)}
                    </td>
                    <td className="px-2.5 py-3 text-right align-middle tabular-nums whitespace-nowrap">
                      {isAnnual ? `${includedMonthsCount}개월` : prevMoMDelta.text}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          /* SKU Contribution & Margin Grade Tab */
          <div className="space-y-4 p-4">
            {(isAnnual || activeEntity !== 'all') && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-2 text-xs text-indigo-900">
                {isAnnual
                  ? `${reportYear}년 1~12월(${includedMonthsCount}개월) 전체 출고 SKU 누적 판매수량·매출·순이익·등급 순위입니다.`
                  : ''}
                {activeEntity !== 'all'
                  ? `${isAnnual ? ' ' : ''}품목별 SKU 원장은 워크스페이스 통합 출고 기준(테이포프+벨로드 합산)으로 집계됩니다.`
                  : ''}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['all', `전체 (${krwFmt.format(data.skus.length)})`],
                    [
                      'top_sa',
                      `S·A등급 Top 효자 (${data.skuSummary.gradeCounts.S + data.skuSummary.gradeCounts.A})`,
                    ],
                    [
                      'bc',
                      `B~C등급 (${data.skuSummary.gradeCounts.B + data.skuSummary.gradeCounts.C})`,
                    ],
                    [
                      'alert',
                      `역마진·저마진 점검 필요 (${data.skuSummary.negativeMarginCount + data.skuSummary.lowMarginCount})`,
                    ],
                  ] as Array<[SkuGradeFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSkuFilter(key)}
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                      skuFilter === key
                        ? key === 'alert'
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-background hover:bg-muted'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>기여도 기준: S ≥0.38% · A ≥0.19% · B ≥0.12% · C ≥0.07%</span>
                {data.skuSummary.withLatestImportCostCount > 0 && (
                  <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 font-medium text-indigo-700">
                    12월 최신 수입원가 연동 {data.skuSummary.withLatestImportCostCount}개 SKU
                  </span>
                )}
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[1260px] table-fixed border-collapse text-xs">
                <colgroup>
                  <col className="w-[64px]" />
                  <col className="w-[320px]" />
                  <col className="w-[115px]" />
                  <col className="w-[130px]" />
                  <col className="w-[175px]" />
                  <col className="w-[115px]" />
                  <col className="w-[140px]" />
                  <col className="w-[115px]" />
                  <col className="w-[86px]" />
                </colgroup>
                <thead className="border-b bg-slate-100 text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-center align-middle font-semibold whitespace-nowrap">
                      등급
                    </th>
                    <th className="sticky left-0 z-20 border-r bg-slate-100 px-3 py-2.5 text-left align-middle font-semibold whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] dark:bg-slate-900">
                      SKU / 상품명 · 옵션
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      판매수량(주문)
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      매출액 (기여도)
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      적용원가 · 최신수입원가
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      총 제품원가
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      수수료 · 배송/박스비
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      순이익금
                    </th>
                    <th className="px-3 py-2.5 text-right align-middle font-semibold whitespace-nowrap">
                      이익률
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSkus.slice(0, 150).map((item) => (
                    <SkuTableRow key={item.sku} item={item} />
                  ))}
                  {filteredSkus.length === 0 && (
                    <tr>
                      <td
                        colSpan={SKU_TABLE_COL_COUNT}
                        className="px-4 py-10 text-center text-muted-foreground"
                      >
                        조건에 일치하는 품목이 없습니다.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {filteredSkus.length > 150 && (
                <div className="border-t bg-muted/30 px-4 py-2 text-center text-xs text-muted-foreground">
                  상위 150개 품목을 표시 중입니다 (전체 {krwFmt.format(filteredSkus.length)}개 ·
                  검색어로 원하는 SKU를 즉시 찾을 수 있습니다).
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Modals */}
      {showUploadModal && renderUploadModal()}

      {showLiveModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="SaaS 실시간 자동 집계"
        >
          <div className="w-full max-w-2xl rounded-xl border bg-background p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <RefreshCw className="size-5 text-primary" />
                <h2 className="text-lg font-semibold">
                  SaaS 실시간 출고·주문 자동 집계 (
                  {isAnnual ? lastMonthlyMonth : snapshot.reportMonth})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowLiveModal(false)}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              선택 월의 운영 DB 주문·출고 데이터를 취소/반품 제외 및 주문번호 중복 제거 후 19개 시트
              수수료·부가세·원가 산식으로 즉시 집계해 현재 스냅샷과 비교합니다.
            </p>

            {liveLoading ? (
              <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-5 animate-spin text-primary" />
                <span>실시간 주문·원가 데이터 집계 중...</span>
              </div>
            ) : liveError ? (
              <div className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
                {liveError}
              </div>
            ) : liveResult ? (
              <div className="mt-4 space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border bg-muted/30 p-3">
                    <div className="text-[11px] text-muted-foreground">집계 포함 주문</div>
                    <div className="mt-1 text-lg font-bold tabular-nums">
                      {krwFmt.format(liveResult.stats.includedOrders)}건
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-3">
                    <div className="text-[11px] text-muted-foreground">취소·중복 제외</div>
                    <div className="mt-1 text-lg font-bold tabular-nums">
                      {krwFmt.format(
                        liveResult.stats.excludedCancelled + liveResult.stats.dedupedDuplicates,
                      )}
                      건
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-3">
                    <div className="text-[11px] text-muted-foreground">실시간 확정매출</div>
                    <div className="mt-1 text-lg font-bold text-indigo-700 tabular-nums">
                      {formatEok(liveResult.grandTotal.confirmedSalesKrw)}
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-3">
                    <div className="text-[11px] text-muted-foreground">실시간 이익률</div>
                    <div className="mt-1 text-lg font-bold text-emerald-700 tabular-nums">
                      {formatPct(liveResult.grandTotal.grossProfitRate, 2)}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border p-3 text-xs">
                  <div className="mb-2 font-semibold">현재 보고 스냅샷 vs SaaS 실시간 비교</div>
                  <div className="grid grid-cols-3 gap-2 border-b pb-1.5 text-muted-foreground">
                    <span>항목</span>
                    <span className="text-right">현재 스냅샷</span>
                    <span className="text-right">SaaS 실시간</span>
                  </div>
                  {[
                    [
                      '확정 매출',
                      formatWon(snapshot.confirmedSalesKrw),
                      formatWon(liveResult.grandTotal.confirmedSalesKrw),
                    ],
                    [
                      '예상 정산금',
                      formatWon(snapshot.expectedSettlementKrw),
                      formatWon(liveResult.grandTotal.expectedSettlementKrw),
                    ],
                    [
                      '매출 총 이익금',
                      formatWon(snapshot.grossProfitKrw),
                      formatWon(liveResult.grandTotal.grossProfitKrw),
                    ],
                    [
                      '매출 총 이익률',
                      formatPct(snapshot.grossProfitRate, 2),
                      formatPct(liveResult.grandTotal.grossProfitRate, 2),
                    ],
                  ].map(([label, a, b]) => (
                    <div key={label} className="grid grid-cols-3 gap-2 py-1.5 tabular-nums">
                      <span className="font-medium">{label}</span>
                      <span className="text-right">{a}</span>
                      <span className="text-right font-semibold text-indigo-700">{b}</span>
                    </div>
                  ))}
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowLiveModal(false)}
                    className="h-9 rounded-md border px-4 text-sm font-medium hover:bg-muted"
                  >
                    닫기
                  </button>
                  <button
                    type="button"
                    disabled={liveSaving}
                    onClick={() => runLiveAggregate(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  >
                    {liveSaving && <Loader2 className="size-4 animate-spin" />}
                    실시간 집계 스냅샷 저장
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

function ChannelGroupBlock({
  group,
  rows,
  subtotal,
  collapsed,
  isAnnual,
  onToggle,
}: {
  group: SalesChannelGroup
  rows: SalesReportChannelRowInput[]
  subtotal: SalesGroupSubtotal
  collapsed: boolean
  isAnnual: boolean
  onToggle: () => void
}) {
  const subNetShip = subtotal.paidShippingKrw - subtotal.actualShippingCostKrw - subtotal.boxCostKrw

  return (
    <>
      <tr className="border-t bg-slate-100/85 dark:bg-slate-900/70">
        <td colSpan={CHANNEL_TABLE_COL_COUNT} className="px-3 py-2">
          <button
            type="button"
            onClick={onToggle}
            className="sticky left-3 inline-flex items-center gap-2 text-xs font-bold text-foreground whitespace-nowrap"
          >
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
            <span className={`size-2.5 rounded-full ${GROUP_COLORS[group].dot}`} />
            <span>{GROUP_COLORS[group].label}</span>
            <span className="font-normal text-muted-foreground">({rows.length}개 사이트)</span>
          </button>
        </td>
      </tr>

      {!collapsed &&
        rows.map((row) => {
          const salesNoShip =
            row.generalSalesKrw + row.alwaysEventSalesKrw + row.eventSalesKrw
          const entityKey = normalizeOwnerEntity(row)
          const alert = classifyChannelShippingAlert(row)
          const netShip = alert.netShippingPnlKrw
          const ratioValue = row.vsRecent3mRatio ?? row.vsPrevMonthRatio
          const ratioIs3m = row.vsRecent3mRatio != null && row.vsRecent3mRatio > 0

          return (
            <tr
              key={`${entityKey}-${row.channelGroup}-${row.rowOrder}-${row.siteName}-${row.mallAccountId ?? ''}`}
              className={`border-t hover:bg-muted/20 ${row.excludedFromSubtotal ? 'opacity-70' : ''}`}
            >
              <td className="sticky left-0 z-10 border-r bg-card px-3 py-2.5 text-left align-middle shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">
                <div className="flex flex-wrap items-center gap-1">
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap ${
                      entityKey === 'belload'
                        ? 'border-teal-200 bg-teal-50 text-teal-700'
                        : 'border-indigo-200 bg-indigo-50 text-indigo-700'
                    }`}
                  >
                    {entityKey === 'belload' ? '벨로드' : '테이포프'}
                  </span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground whitespace-nowrap">
                    {row.salesTypeLabel}
                  </span>
                  <span className="truncate font-semibold text-foreground" title={row.siteName}>
                    {row.siteName}
                  </span>
                  {row.excludedFromSubtotal && (
                    <span className="shrink-0 rounded border border-amber-200 bg-amber-50 px-1 py-0.2 text-[10px] text-amber-700 whitespace-nowrap">
                      소계제외
                    </span>
                  )}
                  {alert.alertType === 'center_inbound' && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.2 text-[10px] font-semibold text-blue-700 whitespace-nowrap">
                      <Package className="size-2.5" />
                      센터물류
                    </span>
                  )}
                  {alert.alertType === 'free_shipping_erosion' && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.2 text-[10px] font-semibold text-rose-700 whitespace-nowrap">
                      <AlertTriangle className="size-2.5" />
                      무배잠식 {(alert.erosionRate * 100).toFixed(1)}%
                    </span>
                  )}
                </div>
                {row.mallAccountId && (
                  <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                    {row.mallAccountId}
                  </div>
                )}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                <div>{formatWon(salesNoShip)}</div>
                {(row.alwaysEventSalesKrw > 0 || row.eventSalesKrw > 0) && (
                  <div className="text-[10px] text-muted-foreground">
                    행사 {formatWon(row.alwaysEventSalesKrw + row.eventSalesKrw)}
                  </div>
                )}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                {row.paidShippingKrw > 0 ? (
                  <span className="text-emerald-700">+{formatWon(row.paidShippingKrw)}</span>
                ) : (
                  <span className="text-muted-foreground">0원</span>
                )}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle font-semibold tabular-nums whitespace-nowrap">
                {formatWon(row.confirmedSalesKrw)}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                <div className="font-medium text-blue-700">
                  {formatWon(row.expectedSettlementKrw)}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  수수료 {formatWon(row.platformFeeKrw)} (
                  {row.feeRate != null ? formatPct(row.feeRate, 1) : '-'})
                </div>
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                {formatWon(row.productCostKrw)}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                <div>{formatWon(row.actualShippingCostKrw + row.boxCostKrw)}</div>
                <div className="text-[10px] text-muted-foreground">
                  {krwFmt.format(row.parcelCount)}건 · 박스 {formatWon(row.boxCostKrw)}
                </div>
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                <div
                  className={`font-bold ${
                    netShip > 0
                      ? 'text-emerald-700'
                      : netShip < 0
                        ? 'text-rose-600'
                        : 'text-muted-foreground'
                  }`}
                >
                  {formatSignedWon(netShip)}
                </div>
                {netShip < 0 && alert.erosionRate > 0 && (
                  <div className="text-[10px] text-rose-600/80">
                    잠식 {(alert.erosionRate * 100).toFixed(1)}%
                  </div>
                )}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                <div className="font-semibold text-foreground">
                  {formatPct(row.profitRateExclShipping, 1)}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {formatWon(row.profitExclShippingKrw)}
                </div>
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                <span
                  className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-semibold ${marginBadgeClass(row.grossProfitRate)}`}
                >
                  {formatPct(row.grossProfitRate, 1)}
                </span>
              </td>
              <td
                className={`px-2.5 py-2.5 text-right align-middle font-semibold tabular-nums whitespace-nowrap ${
                  row.grossProfitKrw < 0 ? 'text-rose-600' : 'text-emerald-700'
                }`}
              >
                {formatWon(row.grossProfitKrw)}
              </td>
              <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
                {isAnnual ? (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                    {row.activeMonths ?? 0}개월
                  </span>
                ) : ratioValue != null && ratioValue > 0 ? (
                  <div>
                    <span
                      className={`inline-flex items-center gap-0.5 font-medium ${
                        ratioValue >= 1 ? 'text-emerald-700' : 'text-rose-600'
                      }`}
                    >
                      {ratioValue >= 1 ? (
                        <ArrowUpRight className="size-3" />
                      ) : (
                        <ArrowDownRight className="size-3" />
                      )}
                      {(ratioValue * 100).toFixed(0)}%
                    </span>
                    <div className="text-[10px] text-muted-foreground">
                      {ratioIs3m ? '3개월평균' : '전월대비'}
                    </div>
                  </div>
                ) : (
                  <span className="text-muted-foreground">-</span>
                )}
              </td>
            </tr>
          )
        })}

      {/* Group Sub Total Row */}
      <tr className="border-t bg-slate-50 font-semibold dark:bg-slate-900/50">
        <td className="sticky left-0 z-10 border-r bg-slate-50 px-3 py-2.5 text-left align-middle whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] dark:bg-slate-900">
          {GROUP_COLORS[group].label} Sub Total
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          {formatWon(
            subtotal.generalSalesKrw + subtotal.alwaysEventSalesKrw + subtotal.eventSalesKrw,
          )}
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle text-emerald-700 tabular-nums whitespace-nowrap">
          +{formatWon(subtotal.paidShippingKrw)}
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          {formatWon(subtotal.confirmedSalesKrw)}
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          <div className="text-blue-800 dark:text-blue-300">
            {formatWon(subtotal.expectedSettlementKrw)}
          </div>
          <div className="text-[10px] font-normal text-muted-foreground">
            수수료 {formatWon(subtotal.platformFeeKrw)}
          </div>
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          {formatWon(subtotal.productCostKrw)}
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          <div>{formatWon(subtotal.actualShippingCostKrw + subtotal.boxCostKrw)}</div>
          <div className="text-[10px] font-normal text-muted-foreground">
            {krwFmt.format(subtotal.parcelCount)}건
          </div>
        </td>
        <td
          className={`px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap ${
            subNetShip >= 0 ? 'text-emerald-700' : 'text-rose-600'
          }`}
        >
          {formatSignedWon(subNetShip)}
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          <div>{formatPct(subtotal.profitRateExclShipping, 2)}</div>
          <div className="text-[10px] font-normal text-muted-foreground">
            {formatWon(subtotal.profitExclShippingKrw)}
          </div>
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
          <span
            className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-bold ${marginBadgeClass(subtotal.grossProfitRate)}`}
          >
            {formatPct(subtotal.grossProfitRate, 2)}
          </span>
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle text-emerald-700 tabular-nums whitespace-nowrap">
          {formatWon(subtotal.grossProfitKrw)}
        </td>
        <td className="px-2.5 py-2.5 text-right align-middle text-muted-foreground tabular-nums whitespace-nowrap">
          비중 {formatPct(subtotal.salesShare)}
        </td>
      </tr>
    </>
  )
}

function SkuTableRow({ item }: { item: SalesReportSkuRowInput }) {
  const importCostDiff =
    item.latestImportUnitCostKrw != null && item.unitCostKrw != null && item.unitCostKrw > 0
      ? item.latestImportUnitCostKrw - item.unitCostKrw
      : null

  return (
    <tr className="border-b last:border-0 hover:bg-muted/20">
      <td className="px-3 py-2.5 text-center align-middle whitespace-nowrap">
        <span
          className={`inline-flex size-6 items-center justify-center rounded-md border text-xs font-bold ${gradeBadgeClass(item.contributionGrade)}`}
        >
          {item.contributionGrade}
        </span>
      </td>
      <td className="sticky left-0 z-10 border-r bg-card px-3 py-2.5 text-left align-middle shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-medium text-foreground" title={item.productName}>
            {item.productName}
          </span>
          {(item.marginAlert === 'negative' || item.marginAlert === 'low') && (
            <AlertTriangle className="size-3.5 shrink-0 text-rose-500" />
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="shrink-0 font-mono">{item.sku}</span>
          {item.optionName && <span className="truncate">· {item.optionName}</span>}
        </div>
      </td>
      <td className="px-3 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
        <div className="font-semibold">{krwFmt.format(item.quantity)}개</div>
        <div className="text-[10px] text-muted-foreground">{krwFmt.format(item.orderCount)}건</div>
      </td>
      <td className="px-3 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
        <div className="font-semibold">{formatWon(item.salesKrw)}</div>
        <div className="text-[10px] text-muted-foreground">
          기여 {(item.contributionShare * 100).toFixed(2)}%
        </div>
      </td>
      <td className="px-3 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
        <div>{item.unitCostKrw != null ? formatWon(item.unitCostKrw) : '-'}</div>
        {item.latestImportUnitCostKrw != null && (
          <div className="mt-0.5 text-[10px]">
            <span className="rounded bg-indigo-50 px-1 py-0.2 font-medium text-indigo-700">
              최신 {formatWon(item.latestImportUnitCostKrw)}
            </span>
            {importCostDiff != null && Math.abs(importCostDiff) >= 10 && (
              <span
                className={`ml-1 font-medium ${importCostDiff > 0 ? 'text-rose-600' : 'text-emerald-700'}`}
              >
                ({importCostDiff > 0 ? '+' : ''}
                {krwFmt.format(Math.round(importCostDiff))})
              </span>
            )}
          </div>
        )}
      </td>
      <td className="px-3 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
        {formatWon(item.productCostKrw)}
      </td>
      <td className="px-3 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
        <div>{formatWon(item.platformFeeKrw + item.shippingAndBoxCostKrw)}</div>
        <div className="text-[10px] text-muted-foreground">
          수수료 {formatWon(item.platformFeeKrw)}
        </div>
      </td>
      <td
        className={`px-3 py-2.5 text-right align-middle font-semibold tabular-nums whitespace-nowrap ${
          item.netProfitKrw < 0 ? 'text-rose-600' : 'text-emerald-700'
        }`}
      >
        {formatWon(item.netProfitKrw)}
      </td>
      <td className="px-3 py-2.5 text-right align-middle tabular-nums whitespace-nowrap">
        <span
          className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-semibold ${marginBadgeClass(item.profitRate)}`}
        >
          {formatPct(item.profitRate, 1)}
        </span>
      </td>
    </tr>
  )
}

function MonthlyTrendChart({
  history,
  activeMonth,
  onHover,
  onSelectMonth,
}: {
  history: SalesReportMonthlyHistoryInput[]
  activeMonth: string
  onHover: (item: SalesReportMonthlyHistoryInput | null) => void
  onSelectMonth: (ym: string) => void
}) {
  const recent = history.slice(-24)
  if (recent.length === 0) {
    return (
      <div className="flex h-56 items-center justify-center text-xs text-muted-foreground">
        월별 역사 매출 데이터가 없습니다.
      </div>
    )
  }

  const maxSales = Math.max(...recent.map((h) => h.totalSalesKrw), 1)
  const chartW = 560
  const chartH = 210
  const padL = 42
  const padR = 16
  const padT = 16
  const padB = 34
  const innerW = chartW - padL - padR
  const innerH = chartH - padT - padB
  const step = innerW / Math.max(recent.length, 1)
  const barW = Math.max(6, Math.min(18, step * 0.62))

  const profitPoints = recent
    .map((h, idx) => {
      if (h.grossProfitRate == null || !Number.isFinite(h.grossProfitRate)) return null
      const x = padL + idx * step + step / 2
      const ratio = Math.min(0.5, Math.max(0, h.grossProfitRate)) / 0.5
      const y = padT + innerH * (1 - ratio)
      return { x, y, month: h.reportMonth, rate: h.grossProfitRate }
    })
    .filter((p): p is { x: number; y: number; month: string; rate: number } => p !== null)

  const polylineStr = profitPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <div className="mt-3">
      <svg
        viewBox={`0 0 ${chartW} ${chartH}`}
        className="h-56 w-full overflow-visible"
        role="img"
        aria-label="월별 매출 및 이익률 추이 차트"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + innerH * (1 - t)
          return (
            <g key={t}>
              <line
                x1={padL}
                x2={chartW - padR}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeDasharray={t > 0 ? '3 3' : undefined}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-muted-foreground text-[9px]"
              >
                {((maxSales * t) / 100_000_000).toFixed(1)}억
              </text>
            </g>
          )
        })}

        {recent.map((h, idx) => {
          const x = padL + idx * step + (step - barW) / 2
          const barH = Math.max(2, (h.totalSalesKrw / maxSales) * innerH)
          const y = padT + innerH - barH
          const isActive = h.reportMonth === activeMonth
          const is2026 = h.reportMonth.startsWith('2026-')
          return (
            <g
              key={h.reportMonth}
              className="cursor-pointer"
              onMouseEnter={() => onHover(h)}
              onMouseLeave={() => onHover(null)}
              onClick={() => onSelectMonth(h.reportMonth)}
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={2.5}
                className={
                  isActive
                    ? 'fill-indigo-600'
                    : is2026
                      ? 'fill-indigo-400/80 hover:fill-indigo-500'
                      : 'fill-slate-300 hover:fill-slate-400'
                }
              />
              {(idx % 3 === 0 || idx === recent.length - 1) && (
                <text
                  x={x + barW / 2}
                  y={chartH - 12}
                  textAnchor="middle"
                  className={`text-[9px] ${isActive ? 'fill-indigo-700 font-bold' : 'fill-muted-foreground'}`}
                >
                  {h.reportMonth.slice(2)}
                </text>
              )}
            </g>
          )
        })}

        {profitPoints.length >= 2 && (
          <>
            <polyline fill="none" stroke="#059669" strokeWidth={2} points={polylineStr} />
            {profitPoints.map((p) => (
              <circle
                key={p.month}
                cx={p.x}
                cy={p.y}
                r={3}
                className="fill-emerald-600 stroke-background"
                strokeWidth={1.5}
              />
            ))}
          </>
        )}
      </svg>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-slate-300" />
            2025 매출
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-indigo-500" />
            2026 매출
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-600" />
            이익률(%) 추이
          </span>
        </div>
        <span>막대를 클릭하면 해당 월 스냅샷으로 이동합니다</span>
      </div>
    </div>
  )
}
