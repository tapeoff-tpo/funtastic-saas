'use client'

import { useCallback, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Download,
  Flame,
  Loader2,
  PackageCheck,
  PackageX,
  RefreshCw,
  Rocket,
  Search,
  Sparkles,
  TrendingUp,
  Trophy,
  Warehouse,
  X,
} from 'lucide-react'
import { formatUnitCostSourceLabel } from '@/lib/analytics/product-intelligence-formulas'
import type {
  BestProductRow,
  BestProductSort,
  DeadStockFilter,
  DeadStockRow,
  NewProductReactionStatus,
  NewProductRow,
  ProductIntelligenceResponse,
  SkuIntelligenceDetail,
} from '@/lib/analytics/product-intelligence-types'
import type { SalesOwnerEntityKey } from '@/lib/analytics/sales-report-types'

type ActiveMainTab = 'best' | 'new' | 'dead'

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

function gradeBadgeClass(grade: string): string {
  switch (grade) {
    case 'S':
      return 'bg-indigo-600 text-white'
    case 'A':
      return 'bg-blue-600 text-white'
    case 'B':
      return 'bg-emerald-600 text-white'
    case 'C':
      return 'bg-amber-500 text-white'
    default:
      return 'bg-slate-200 text-slate-700'
  }
}

export function ProductIntelligenceDashboard({
  initialData,
  initialTab = 'best',
}: {
  initialData: ProductIntelligenceResponse
  initialTab?: ActiveMainTab
}) {
  const [data, setData] = useState<ProductIntelligenceResponse>(initialData)
  const [activeTab, setActiveTab] = useState<ActiveMainTab>(initialTab)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Query state
  const [periodKey, setPeriodKey] = useState<string>(initialData.period.requestedPeriod || 'latest_month')
  const [entity, setEntity] = useState<SalesOwnerEntityKey>(initialData.kpi.entityFilter)
  const [bestSort, setBestSort] = useState<BestProductSort>('sales')
  const [newWindowDays, setNewWindowDays] = useState<30 | 60 | 90>(
    (initialData.newProductsSummary.windowDays as 30 | 60 | 90) || 60,
  )
  const [skuPrefixMode, setSkuPrefixMode] = useState<'window' | 'prefix_112'>(
    initialData.newProductsSummary.skuPrefixMode || 'window',
  )
  const [deadStockFilter, setDeadStockFilter] = useState<DeadStockFilter>('all_risk')
  const [excludeRecentArrivals, setExcludeRecentArrivals] = useState<boolean>(
    initialData.deadStockSummary.excludeRecentArrivals,
  )

  // Local instant UI filters
  const [bestSearch, setBestSearch] = useState('')
  const [expansionOnly, setExpansionOnly] = useState(false)
  const [stockoutOnly, setStockoutOnly] = useState(false)
  const [newSearch, setNewSearch] = useState('')
  const [newReactionFilter, setNewReactionFilter] = useState<'all' | NewProductReactionStatus>('all')
  const [deadSearch, setDeadSearch] = useState('')

  // Right-side SKU detail drawer state
  const [drawerSku, setDrawerSku] = useState<string | null>(null)
  const [drawerDetail, setDrawerDetail] = useState<SkuIntelligenceDetail | null>(null)
  const [drawerLoading, setDrawerLoading] = useState(false)

  const fetchIntelligence = useCallback(
    async (overrides?: {
      period?: string
      entity?: SalesOwnerEntityKey
      bestSort?: BestProductSort
      newWindowDays?: 30 | 60 | 90
      skuPrefixMode?: 'window' | 'prefix_112'
      deadStockFilter?: DeadStockFilter
      excludeRecentArrivals?: boolean
    }) => {
      const nextPeriod = overrides?.period ?? periodKey
      const nextEntity = overrides?.entity ?? entity
      const nextBestSort = overrides?.bestSort ?? bestSort
      const nextNewWindow = overrides?.newWindowDays ?? newWindowDays
      const nextPrefixMode = overrides?.skuPrefixMode ?? skuPrefixMode
      const nextDeadFilter = overrides?.deadStockFilter ?? deadStockFilter
      const nextExcludeRecent = overrides?.excludeRecentArrivals ?? excludeRecentArrivals

      setLoading(true)
      setErrorMsg(null)
      try {
        const qs = new URLSearchParams({
          period: nextPeriod,
          entity: nextEntity,
          bestSort: nextBestSort,
          newWindowDays: String(nextNewWindow),
          skuPrefixMode: nextPrefixMode,
          deadStockFilter: nextDeadFilter,
          excludeRecentArrivals: nextExcludeRecent ? '1' : '0',
        })
        const res = await fetch(`/api/analytics/product-intelligence?${qs.toString()}`, {
          cache: 'no-store',
        })
        const json = await res.json()
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error ?? '데이터 조회에 실패했습니다.')
        }
        setData(json as ProductIntelligenceResponse)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '알 수 없는 오류가 발생했습니다.')
      } finally {
        setLoading(false)
      }
    },
    [
      periodKey,
      entity,
      bestSort,
      newWindowDays,
      skuPrefixMode,
      deadStockFilter,
      excludeRecentArrivals,
    ],
  )

  const openSkuDrawer = useCallback(
    async (sku: string) => {
      setDrawerSku(sku)
      setDrawerDetail(null)
      setDrawerLoading(true)
      try {
        const qs = new URLSearchParams({
          section: 'sku_detail',
          sku,
          period: periodKey,
        })
        const res = await fetch(`/api/analytics/product-intelligence?${qs.toString()}`, {
          cache: 'no-store',
        })
        const json = await res.json()
        if (res.ok && json?.detail) {
          setDrawerDetail(json.detail as SkuIntelligenceDetail)
        }
      } catch {
        // Keep drawer open with fallback state
      } finally {
        setDrawerLoading(false)
      }
    },
    [periodKey],
  )

  const handlePeriodChange = (next: string) => {
    setPeriodKey(next)
    void fetchIntelligence({ period: next })
  }

  const handleEntityChange = (next: SalesOwnerEntityKey) => {
    setEntity(next)
    void fetchIntelligence({ entity: next })
  }

  const handleBestSortChange = (next: BestProductSort) => {
    setBestSort(next)
    void fetchIntelligence({ bestSort: next })
  }

  const handleNewWindowChange = (days: 30 | 60 | 90) => {
    setNewWindowDays(days)
    setSkuPrefixMode('window')
    void fetchIntelligence({ newWindowDays: days, skuPrefixMode: 'window' })
  }

  const handlePrefix112Toggle = () => {
    const next = skuPrefixMode === 'prefix_112' ? 'window' : 'prefix_112'
    setSkuPrefixMode(next)
    void fetchIntelligence({ skuPrefixMode: next })
  }

  const handleDeadFilterChange = (next: DeadStockFilter) => {
    setDeadStockFilter(next)
    void fetchIntelligence({ deadStockFilter: next })
  }

  const handleToggleExcludeRecent = () => {
    const next = !excludeRecentArrivals
    setExcludeRecentArrivals(next)
    void fetchIntelligence({ excludeRecentArrivals: next })
  }

  // Filtered table rows
  const filteredBestRows = useMemo(() => {
    const q = bestSearch.trim().toLowerCase()
    return data.bestProducts.filter((row) => {
      if (expansionOnly && !row.recommendExpansion) return false
      if (stockoutOnly && !row.stockoutAlert) return false
      if (!q) return true
      return (
        row.sku.toLowerCase().includes(q) ||
        row.productName.toLowerCase().includes(q) ||
        (row.optionName ?? '').toLowerCase().includes(q) ||
        row.topChannels.some((c) => c.channelName.toLowerCase().includes(q))
      )
    })
  }, [data.bestProducts, bestSearch, expansionOnly, stockoutOnly])

  const filteredNewRows = useMemo(() => {
    const q = newSearch.trim().toLowerCase()
    return data.newProducts.filter((row) => {
      if (newReactionFilter !== 'all' && row.reactionStatus !== newReactionFilter) return false
      if (!q) return true
      return (
        row.sku.toLowerCase().includes(q) ||
        row.productName.toLowerCase().includes(q) ||
        (row.optionName ?? '').toLowerCase().includes(q) ||
        (row.importBatchCode ?? '').toLowerCase().includes(q)
      )
    })
  }, [data.newProducts, newSearch, newReactionFilter])

  const filteredDeadRows = useMemo(() => {
    const q = deadSearch.trim().toLowerCase()
    return data.deadStock.filter((row) => {
      if (!q) return true
      return (
        row.sku.toLowerCase().includes(q) ||
        row.productName.toLowerCase().includes(q) ||
        (row.optionName ?? '').toLowerCase().includes(q) ||
        row.warehouseLocation.toLowerCase().includes(q)
      )
    })
  }, [data.deadStock, deadSearch])

  const maxDeadCapital = useMemo(
    () => Math.max(1, ...filteredDeadRows.map((r) => r.tiedUpCapitalKrw)),
    [filteredDeadRows],
  )

  const deadExportHref = useMemo(() => {
    const qs = new URLSearchParams({
      period: periodKey,
      deadStockFilter,
      excludeRecentArrivals: excludeRecentArrivals ? '1' : '0',
    })
    if (deadSearch.trim()) qs.set('search', deadSearch.trim())
    return `/api/analytics/product-intelligence/export?${qs.toString()}`
  }, [periodKey, deadStockFilter, excludeRecentArrivals, deadSearch])

  const { kpi, period } = data
  const latestMonthLabel = period.latestConfirmedMonth ?? '2026-12'

  const periodTabs = [
    { key: 'latest_month', label: `최신 확정월 (${latestMonthLabel})` },
    { key: 'last_3m', label: '최근 3개월 (2026.10~12)' },
    { key: 'annual_2026', label: '2026 연간 누계' },
    { key: 'current_month', label: `이번 달 실시간 (${period.currentKstMonth})` },
  ]

  return (
    <div className="min-w-0 space-y-5 overflow-x-hidden">
      {/* Header + Smart Period & Entity Controls */}
      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight">상품 · 재고 판매분석 인텔리전스</h1>
              <span className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200">
                {period.label}
              </span>
              {loading && (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  집계 중...
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              확정 매출·손익 스냅샷과 채널 출고 원장·창고 실재고·다중 원가를 직결해 채널 확장, 신상품 초동 반응, 악성재고 소진 액션을 즉시 실행합니다.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="월 직접 선택"
              value={/^\d{4}-\d{2}$/.test(periodKey) ? periodKey : ''}
              onChange={(e) => {
                if (e.target.value) handlePeriodChange(e.target.value)
              }}
              className="h-9 rounded-md border bg-background px-2.5 text-xs font-medium"
            >
              <option value="">월 직접 선택</option>
              {period.availableMonths.map((ym) => (
                <option key={ym} value={ym}>
                  {ym.slice(0, 4)}년 {Number(ym.slice(5, 7))}월 확정
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => fetchIntelligence()}
              disabled={loading}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-background px-3 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              새로고침
            </button>
          </div>
        </div>

        {/* One-Click Period Tabs + Entity Tabs */}
        <div className="mt-3.5 flex flex-col gap-2.5 border-t pt-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="조회 기간 원클릭 선택">
            {periodTabs.map((t) => {
              const active = periodKey === t.key
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handlePeriodChange(t.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {t.label}
                </button>
              )
            })}
          </div>

          <div
            className="inline-flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs font-semibold"
            role="tablist"
            aria-label="사업자 선택"
          >
            {(
              [
                { key: 'all', label: '종합' },
                { key: 'tapeoff', label: '테이포프' },
                { key: 'belload', label: '벨로드' },
              ] as const
            ).map((ent) => {
              const active = entity === ent.key
              return (
                <button
                  key={ent.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleEntityChange(ent.key)}
                  className={`rounded-md px-2.5 py-1 transition-colors ${
                    active
                      ? ent.key === 'tapeoff'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : ent.key === 'belload'
                          ? 'bg-teal-600 text-white shadow-xs'
                          : 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {ent.label}
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {errorMsg && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {/* Top Real-Data KPI Band (Confirmed Sales + Profit + Inventory & Dead-Stock Alarm) */}
      <section aria-label="확정 매출 및 재고자산 요약 KPI" className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-5">
        {/* Card 1: Total Confirmed Sales */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>{period.isLiveAggregate ? '실시간 주문매출' : '총 확정매출'}</span>
            {kpi.salesChangeRate !== null && (
              <span
                className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  kpi.salesChangeRate >= 0
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-rose-50 text-rose-700'
                }`}
              >
                {kpi.salesChangeRate >= 0 ? (
                  <ArrowUpRight className="size-3" />
                ) : (
                  <ArrowDownRight className="size-3" />
                )}
                {kpi.salesChangeRate >= 0 ? '+' : ''}
                {formatPct(kpi.salesChangeRate, 1)}
              </span>
            )}
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums tracking-tight">
            {formatWon(kpi.confirmedSalesKrw)}
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {kpi.prevPeriodLabel && kpi.prevPeriodSalesKrw !== null
              ? `${kpi.prevPeriodLabel} (${formatCompactWon(kpi.prevPeriodSalesKrw)})`
              : `${period.periodStart} ~ ${period.periodEnd}`}
          </p>
        </div>

        {/* Card 2: Pure Product Sales & Expected Settlement */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs font-medium text-muted-foreground">순수 상품매출 · 예상 정산금</div>
          <div className="mt-2 text-2xl font-bold tabular-nums tracking-tight">
            {formatWon(kpi.pureProductSalesKrw)}
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            예상 정산금 <span className="font-semibold text-foreground">{formatWon(kpi.expectedSettlementKrw)}</span>
          </p>
        </div>

        {/* Card 3: Gross Profit & Margin */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>매출총이익금 · 이익률</span>
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700">
              {formatPct(kpi.grossProfitRate, 2)}
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums tracking-tight text-emerald-700">
            {formatWon(kpi.grossProfitKrw)}
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            수수료·원가·부가세·배송/박스비 반영 확정 손익
          </p>
        </div>

        {/* Card 4: Sold Qty & Active SKUs */}
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs font-medium text-muted-foreground">총 판매(출고) 수량 · 활성 SKU</div>
          <div className="mt-2 text-2xl font-bold tabular-nums tracking-tight">
            {wonFmt.format(kpi.totalSoldQty)}
            <span className="ml-1 text-sm font-normal text-muted-foreground">개</span>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            활성 판매 SKU <span className="font-semibold text-foreground">{wonFmt.format(kpi.activeSoldSkuCount)}종</span>
          </p>
        </div>

        {/* Card 5: Total Inventory Valuation & Dead-Stock Cash Alarm (Click -> Dead Stock Tab) */}
        <button
          type="button"
          onClick={() => setActiveTab('dead')}
          className="group rounded-xl border border-rose-200 bg-rose-50/40 p-4 text-left shadow-xs transition-colors hover:border-rose-300 hover:bg-rose-50/70"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-rose-800">
            <span className="inline-flex items-center gap-1">
              <Warehouse className="size-3.5" />
              창고 재고자산 · 악성 경보
            </span>
            <span className="text-[11px] underline underline-offset-2 group-hover:text-rose-950">
              진단 보기 →
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums tracking-tight text-foreground">
            {formatWon(kpi.totalInventoryValueKrw)}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
            <span className="font-semibold text-rose-700">
              90일+ 악성 {formatCompactWon(kpi.deadStock90ValueKrw)} ({wonFmt.format(kpi.deadStock90SkuCount)}종)
            </span>
            {kpi.costMissingSkuCount > 0 && (
              <span className="text-muted-foreground">
                · 원가 미등록 {wonFmt.format(kpi.costMissingSkuCount)}종 별도
              </span>
            )}
          </div>
        </button>
      </section>

      {/* 3 Actionable Product & Inventory Intelligence Tabs */}
      <section className="rounded-xl border bg-card shadow-xs">
        <div
          className="grid gap-2 border-b p-3 sm:grid-cols-3"
          role="tablist"
          aria-label="3대 액션형 상품·재고 인텔리전스"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'best'}
            onClick={() => setActiveTab('best')}
            className={`flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-left transition-all ${
              activeTab === 'best'
                ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 shadow-xs'
                : 'border-transparent bg-muted/40 text-muted-foreground hover:bg-muted'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-bold">
                <Trophy className="size-4 shrink-0 text-amber-500" />
                <span>베스트 상품 × 판매채널</span>
              </div>
              <p className="mt-0.5 text-[11px] opacity-80">
                확장 추천 {data.bestProductsSummary.expansionCandidateCount}종 · 품절 주의{' '}
                {data.bestProductsSummary.stockoutAlertCount}종
              </p>
            </div>
            <span className="rounded-full bg-background px-2 py-0.5 text-xs font-bold tabular-nums shadow-2xs">
              {wonFmt.format(data.bestProductsSummary.totalRankedSkus)}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'new'}
            onClick={() => setActiveTab('new')}
            className={`flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-left transition-all ${
              activeTab === 'new'
                ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950 shadow-xs'
                : 'border-transparent bg-muted/40 text-muted-foreground hover:bg-muted'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-bold">
                <Sparkles className="size-4 shrink-0 text-emerald-600" />
                <span>신상품 판매현황 & 초동 반응</span>
              </div>
              <p className="mt-0.5 text-[11px] opacity-80">
                개시 {data.newProductsSummary.launchedSkuCount}종 · 미개시{' '}
                {data.newProductsSummary.unlaunchedSkuCount}종 · 히트 {data.newProductsSummary.hotCount}종
              </p>
            </div>
            <span className="rounded-full bg-background px-2 py-0.5 text-xs font-bold tabular-nums shadow-2xs">
              {wonFmt.format(data.newProductsSummary.totalNewSkus)}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'dead'}
            onClick={() => setActiveTab('dead')}
            className={`flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-left transition-all ${
              activeTab === 'dead'
                ? 'border-rose-600 bg-rose-50/80 text-rose-950 shadow-xs'
                : 'border-transparent bg-muted/40 text-muted-foreground hover:bg-muted'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-bold">
                <AlertTriangle className="size-4 shrink-0 text-rose-600" />
                <span>악성재고 · 체화재고 소진 레이더</span>
              </div>
              <p className="mt-0.5 text-[11px] opacity-80">
                묶인 현금 {formatCompactWon(data.deadStockSummary.totalRiskValueKrw)} ·{' '}
                {wonFmt.format(data.deadStockSummary.totalRiskSkuCount)}종
              </p>
            </div>
            <span className="rounded-full bg-background px-2 py-0.5 text-xs font-bold tabular-nums text-rose-700 shadow-2xs">
              {wonFmt.format(data.deadStockSummary.critical90Count)}
            </span>
          </button>
        </div>

        {/* TAB 1: BEST PRODUCTS x CHANNELS */}
        {activeTab === 'best' && (
          <div className="space-y-4 p-4">
            <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'sales', label: '매출액 Top' },
                    { key: 'profit', label: '순이익금 Top' },
                    { key: 'quantity', label: '판매수량 Top' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => handleBestSortChange(s.key)}
                    className={`rounded-md border px-3 py-1.5 text-xs font-semibold ${
                      bestSort === s.key
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'bg-background text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setExpansionOnly((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-semibold ${
                    expansionOnly
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-violet-200 bg-violet-50/70 text-violet-800 hover:bg-violet-100'
                  }`}
                >
                  <Rocket className="size-3.5" />
                  타 채널 확장 추천만 ({data.bestProductsSummary.expansionCandidateCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStockoutOnly((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-semibold ${
                    stockoutOnly
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : 'border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100'
                  }`}
                >
                  <PackageX className="size-3.5" />
                  품절 임박 베스트만 ({data.bestProductsSummary.stockoutAlertCount})
                </button>
              </div>

              <div className="relative w-full lg:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={bestSearch}
                  onChange={(e) => setBestSearch(e.target.value)}
                  placeholder="SKU, 상품명, 채널 검색..."
                  className="h-9 w-full rounded-md border bg-background pl-9 pr-3 text-xs"
                />
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[1100px] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="w-14 px-3 py-2.5 text-center font-semibold">순위</th>
                    <th className="px-3 py-2.5 text-left font-semibold">SKU / 상품명 · 등급</th>
                    <th className="px-3 py-2.5 text-right font-semibold">판매수량</th>
                    <th className="px-3 py-2.5 text-right font-semibold">매출액</th>
                    <th className="px-3 py-2.5 text-right font-semibold">순이익금 · 이익률</th>
                    <th className="min-w-[290px] px-3 py-2.5 text-left font-semibold">
                      판매채널 집중도 · Top 3 채널
                    </th>
                    <th className="min-w-[210px] px-3 py-2.5 text-left font-semibold">
                      창고재고 · 액션 배지
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredBestRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                        조건에 맞는 베스트 상품 데이터가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    filteredBestRows.map((row) => (
                      <BestProductTableRow
                        key={row.sku}
                        row={row}
                        onSelect={() => openSkuDrawer(row.sku)}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: NEW PRODUCTS LAUNCH & INITIAL REACTION */}
        {activeTab === 'new' && (
          <div className="space-y-4 p-4">
            {/* 4 New Product KPIs */}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-lg border bg-muted/20 p-3.5">
                <div className="text-xs font-medium text-muted-foreground">기간 내 신상품 총 종수</div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums">
                  {wonFmt.format(data.newProductsSummary.totalNewSkus)}종
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {skuPrefixMode === 'prefix_112'
                    ? '신규 채번 품번 대역 (112xxx)'
                    : `최근 ${newWindowDays}일 신규 입고·등록`}
                </div>
              </div>

              <div className="rounded-lg border bg-muted/20 p-3.5">
                <div className="text-xs font-medium text-muted-foreground">판매 개시 vs 미개시</div>
                <div className="mt-1.5 flex items-baseline gap-2 text-2xl font-bold tabular-nums">
                  <span className="text-emerald-700">
                    {wonFmt.format(data.newProductsSummary.launchedSkuCount)}종
                  </span>
                  <span className="text-sm font-normal text-muted-foreground">/</span>
                  <span className="text-amber-600">
                    미개시 {wonFmt.format(data.newProductsSummary.unlaunchedSkuCount)}종
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  🔥 히트 {data.newProductsSummary.hotCount}종 · ✅ 순항 {data.newProductsSummary.steadyCount}종
                </div>
              </div>

              <div className="rounded-lg border bg-muted/20 p-3.5">
                <div className="text-xs font-medium text-muted-foreground">신상품 누적 매출액 · 순이익</div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums">
                  {formatWon(data.newProductsSummary.totalNewSalesKrw)}
                </div>
                <div className="mt-0.5 text-[11px] text-emerald-700">
                  누적 이익 {formatWon(data.newProductsSummary.totalNewProfitKrw)}
                </div>
              </div>

              <div className="rounded-lg border bg-muted/20 p-3.5">
                <div className="text-xs font-medium text-muted-foreground">평균 재고 소진율</div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums text-indigo-700">
                  {formatPct(data.newProductsSummary.avgSellThroughRate, 1)}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  입고·보유 기준수량 대비 누적 출고 비율
                </div>
              </div>
            </div>

            {/* New Product Controls */}
            <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                {([30, 60, 90] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => handleNewWindowChange(days)}
                    className={`rounded-md border px-3 py-1.5 text-xs font-semibold ${
                      skuPrefixMode === 'window' && newWindowDays === days
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'bg-background text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    최근 {days}일 신규
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handlePrefix112Toggle}
                  className={`rounded-md border px-3 py-1.5 text-xs font-semibold ${
                    skuPrefixMode === 'prefix_112'
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'bg-background text-muted-foreground hover:bg-muted'
                  }`}
                >
                  신규 품번 대역 (112xxx)
                </button>
                <span className="mx-1 hidden h-4 w-px bg-border sm:inline-block" />
                {(
                  [
                    { key: 'all', label: '전체' },
                    { key: 'hot', label: '🔥 초동 히트' },
                    { key: 'steady', label: '✅ 순항 중' },
                    { key: 'stalled', label: '⚠️ 미개시 · 노출 보강' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setNewReactionFilter(f.key)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                      newReactionFilter === f.key
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'bg-background text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full lg:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={newSearch}
                  onChange={(e) => setNewSearch(e.target.value)}
                  placeholder="신상품 SKU, 상품명, 항차 검색..."
                  className="h-9 w-full rounded-md border bg-background pl-9 pr-3 text-xs"
                />
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[1120px] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold">SKU / 상품명</th>
                    <th className="px-3 py-2.5 text-left font-semibold">입고·등록일 / 항차</th>
                    <th className="min-w-[190px] px-3 py-2.5 text-left font-semibold">
                      판매 / 기준수량 · 재고 소진율
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold">누적 매출 · 이익률</th>
                    <th className="min-w-[240px] px-3 py-2.5 text-left font-semibold">
                      판매 발생 쇼핑몰
                    </th>
                    <th className="min-w-[220px] px-3 py-2.5 text-left font-semibold">
                      초동 반응 판정 · 액션 가이드
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredNewRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                        조건에 해당하는 신상품이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    filteredNewRows.map((row) => (
                      <NewProductTableRow
                        key={row.sku}
                        row={row}
                        onSelect={() => openSkuDrawer(row.sku)}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: DEAD STOCK & OVERSTOCK CLEARANCE RADAR */}
        {activeTab === 'dead' && (
          <div className="space-y-4 p-4">
            {/* 3 Dead Stock Core KPIs */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border bg-muted/20 p-3.5">
                <div className="text-xs font-medium text-muted-foreground">
                  전체 유재고 SKU · 총 재고원가 자산
                </div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums">
                  {formatWon(data.deadStockSummary.totalInventoryValueKrw)}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  유재고 {wonFmt.format(data.deadStockSummary.inStockSkuCount)}종
                  {data.deadStockSummary.costMissingSkuCount > 0
                    ? ` (원가 미등록 ${wonFmt.format(data.deadStockSummary.costMissingSkuCount)}종 별도)`
                    : ''}
                </div>
              </div>

              <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-3.5">
                <div className="text-xs font-semibold text-rose-800">
                  🚨 악성 무판매 재고 (90일+ / 60일 판매 0건)
                </div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums text-rose-700">
                  {formatWon(data.deadStockSummary.critical90ValueKrw)}
                </div>
                <div className="mt-0.5 text-[11px] text-rose-800/80">
                  90일+ 무판매 {wonFmt.format(data.deadStockSummary.critical90Count)}종 (
                  {wonFmt.format(data.deadStockSummary.critical90Qty)}개) · 60일 무판매 추가{' '}
                  {wonFmt.format(data.deadStockSummary.warning60Count)}종 (
                  {formatCompactWon(data.deadStockSummary.warning60ValueKrw)})
                </div>
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3.5">
                <div className="text-xs font-semibold text-amber-900">
                  🐢 과잉 저회전 재고 (소진 예상 180일+ 초과)
                </div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums text-amber-800">
                  {formatWon(data.deadStockSummary.overstock180ValueKrw)}
                </div>
                <div className="mt-0.5 text-[11px] text-amber-900/80">
                  {wonFmt.format(data.deadStockSummary.overstock180Count)}종 ·{' '}
                  {wonFmt.format(data.deadStockSummary.overstock180Qty)}개 보유
                </div>
              </div>
            </div>

            {/* Dead Stock Filter Bar + Excel Download */}
            <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      key: 'all_risk',
                      label: `전체 체화·과잉 (${wonFmt.format(data.deadStockSummary.totalRiskSkuCount)})`,
                    },
                    {
                      key: 'critical_90d',
                      label: `🚨 심각 악성 90일+ (${wonFmt.format(data.deadStockSummary.critical90Count)})`,
                    },
                    {
                      key: 'warning_60d',
                      label: `⚠️ 중기 무판매 60일 (${wonFmt.format(data.deadStockSummary.warning60Count)})`,
                    },
                    {
                      key: 'overstock_180d',
                      label: `🐢 과잉 저회전 180일+ (${wonFmt.format(data.deadStockSummary.overstock180Count)})`,
                    },
                    {
                      key: 'high_volume',
                      label: `📦 대량 보유 재고 (${wonFmt.format(data.deadStockSummary.highVolumeCount)})`,
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => handleDeadFilterChange(f.key)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold ${
                      deadStockFilter === f.key
                        ? 'border-rose-600 bg-rose-600 text-white'
                        : 'bg-background text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={excludeRecentArrivals}
                    onChange={handleToggleExcludeRecent}
                    className="rounded border-gray-300"
                  />
                  <span>
                    신규입고 30일 보호 제외 ({wonFmt.format(data.deadStockSummary.protectedRecentArrivalCount)}종)
                  </span>
                </label>

                <div className="relative w-52">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="search"
                    value={deadSearch}
                    onChange={(e) => setDeadSearch(e.target.value)}
                    placeholder="SKU, 상품명, 로케이션..."
                    className="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-xs"
                  />
                </div>

                <a
                  href={deadExportHref}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Download className="size-3.5" />
                  악성·과잉재고 처방 리스트 엑셀(.xlsx) 다운로드
                </a>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[1220px] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold">SKU / 상품명 · 등급</th>
                    <th className="px-3 py-2.5 text-left font-semibold">창고 로케이션</th>
                    <th className="px-3 py-2.5 text-right font-semibold">현재고</th>
                    <th className="px-3 py-2.5 text-right font-semibold">단가원가</th>
                    <th className="min-w-[180px] px-3 py-2.5 text-right font-semibold">
                      묶인 재고금액 (큰 순)
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold">30일 / 90일 판매</th>
                    <th className="px-3 py-2.5 text-left font-semibold">마지막 판매일 · 채널</th>
                    <th className="px-3 py-2.5 text-right font-semibold">예상 소진</th>
                    <th className="min-w-[230px] px-3 py-2.5 text-left font-semibold">
                      자동 처방 액션 힌트
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredDeadRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-sm text-muted-foreground">
                        조건에 해당하는 체화·과잉재고 품목이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    filteredDeadRows.map((row) => (
                      <DeadStockTableRow
                        key={row.sku}
                        row={row}
                        maxCapital={maxDeadCapital}
                        onSelect={() => openSkuDrawer(row.sku)}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Right-Side SKU Detail Drawer */}
      {drawerSku && (
        <SkuDetailDrawer
          sku={drawerSku}
          detail={drawerDetail}
          loading={drawerLoading}
          onClose={() => setDrawerSku(null)}
        />
      )}
    </div>
  )
}

function BestProductTableRow({
  row,
  onSelect,
}: {
  row: BestProductRow
  onSelect: () => void
}) {
  return (
    <tr
      onClick={onSelect}
      className="cursor-pointer transition-colors hover:bg-indigo-50/40"
    >
      <td className="px-3 py-3 text-center">
        <span
          className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-bold ${
            row.rank <= 3 ? 'bg-amber-100 text-amber-800' : 'bg-muted text-muted-foreground'
          }`}
        >
          {row.rank}
        </span>
      </td>
      <td className="max-w-[280px] px-3 py-3">
        <div className="flex items-center gap-1.5">
          <span
            className={`inline-flex h-4 shrink-0 items-center rounded px-1.5 text-[10px] font-bold ${gradeBadgeClass(
              row.contributionGrade,
            )}`}
          >
            {row.contributionGrade}
          </span>
          <span className="truncate font-semibold text-foreground" title={row.productName}>
            {row.productName}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-mono">{row.sku}</span>
          {row.optionName && <span className="truncate">· {row.optionName}</span>}
        </div>
      </td>
      <td className="px-3 py-3 text-right font-semibold tabular-nums">
        {wonFmt.format(row.quantity)}개
      </td>
      <td className="px-3 py-3 text-right font-bold tabular-nums">{formatWon(row.salesKrw)}</td>
      <td className="px-3 py-3 text-right tabular-nums">
        <div className={`font-semibold ${row.netProfitKrw < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
          {formatWon(row.netProfitKrw)}
        </div>
        <div className="text-[11px] text-muted-foreground">{formatPct(row.profitRate, 1)}</div>
      </td>
      <td className="px-3 py-3">
        {row.channelDataSource === 'monthly_report_only' ? (
          <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
            월별보고 집계
          </span>
        ) : (
          <div className="space-y-1.5">
            {/* Stacked Channel Concentration Mini Bar */}
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
              {row.topChannels.map((ch) => (
                <div
                  key={ch.channelName}
                  style={{
                    width: `${Math.max(4, Math.round(ch.share * 100))}%`,
                    backgroundColor: ch.color,
                  }}
                  title={`${ch.channelName} ${Math.round(ch.share * 100)}% (${wonFmt.format(ch.quantity)}개)`}
                />
              ))}
            </div>
            {/* Top 3 Channel Chips */}
            <div className="flex flex-wrap gap-1">
              {row.topChannels.map((ch) => (
                <span
                  key={ch.channelName}
                  className="inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-[11px] font-medium"
                >
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: ch.color }}
                  />
                  <span>{ch.channelName}</span>
                  <span className="font-bold tabular-nums">{Math.round(ch.share * 100)}%</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </td>
      <td className="px-3 py-3">
        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">
            가용재고 <span className="font-semibold text-foreground">{wonFmt.format(row.availableStockQty)}개</span>
            {row.warehouseLocation !== '미지정' && (
              <span className="ml-1 font-mono text-[10px]">({row.warehouseLocation})</span>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {row.recommendExpansion && (
              <span
                title={row.expansionHint ?? undefined}
                className="inline-flex items-center gap-1 rounded-md bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800"
              >
                🚀 타 채널 확장 추천
              </span>
            )}
            {row.stockoutAlert && (
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                🚨 {row.stockoutLabel}
              </span>
            )}
            {row.nextInboundDate && (
              <span className="inline-flex items-center rounded-md bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">
                입고예정 {row.nextInboundDate}
              </span>
            )}
          </div>
          {row.recommendExpansion && row.suggestedChannels.length > 0 && (
            <div className="text-[11px] text-violet-700">
              미진출 추천: {row.suggestedChannels.slice(0, 3).join(', ')}
            </div>
          )}
        </div>
      </td>
    </tr>
  )
}

function NewProductTableRow({
  row,
  onSelect,
}: {
  row: NewProductRow
  onSelect: () => void
}) {
  const pct = Math.round(row.sellThroughRate * 100)
  const badgeStyle =
    row.reactionStatus === 'hot'
      ? 'bg-rose-100 text-rose-800 border-rose-200'
      : row.reactionStatus === 'steady'
        ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
        : 'bg-amber-100 text-amber-900 border-amber-200'

  return (
    <tr onClick={onSelect} className="cursor-pointer transition-colors hover:bg-emerald-50/30">
      <td className="max-w-[270px] px-3 py-3">
        <div className="truncate font-semibold text-foreground" title={row.productName}>
          {row.productName}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-mono">{row.sku}</span>
          {row.optionName && <span className="truncate">· {row.optionName}</span>}
        </div>
      </td>
      <td className="px-3 py-3 text-xs">
        <div className="font-medium text-foreground">{row.launchDate ?? '-'}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1">
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {row.newSourceLabel}
          </span>
          {row.importBatchCode && (
            <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700">
              {row.importBatchCode}
            </span>
          )}
        </div>
      </td>
      <td className="px-3 py-3">
        <div className="flex items-center justify-between text-xs tabular-nums">
          <span>
            판매 <strong>{wonFmt.format(row.cumulativeSoldQty)}</strong> / 기준{' '}
            {wonFmt.format(row.baseStockQty)}
          </span>
          <span className="font-bold text-indigo-700">{pct}%</span>
        </div>
        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full transition-all ${
              row.reactionStatus === 'hot'
                ? 'bg-rose-500'
                : row.reactionStatus === 'steady'
                  ? 'bg-emerald-500'
                  : 'bg-amber-400'
            }`}
            style={{ width: `${Math.min(100, Math.max(pct > 0 ? 4 : 0, pct))}%` }}
          />
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          현재고 {wonFmt.format(row.currentStockQty)}개
        </div>
      </td>
      <td className="px-3 py-3 text-right tabular-nums">
        <div className="font-bold">{formatWon(row.cumulativeSalesKrw)}</div>
        <div className="text-[11px] text-muted-foreground">
          이익률 {row.cumulativeSalesKrw > 0 ? formatPct(row.profitRate, 1) : '-'}
        </div>
      </td>
      <td className="px-3 py-3">
        {row.soldChannels.length === 0 ? (
          <span className="text-xs text-muted-foreground">아직 판매 발생 채널 없음</span>
        ) : (
          <div className="flex flex-wrap gap-1">
            {row.soldChannels.map((ch) => (
              <span
                key={ch.channelName}
                className="inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-[11px] font-medium"
              >
                <span className="size-2 rounded-full" style={{ backgroundColor: ch.color }} />
                <span>{ch.channelName}</span>
                <span className="font-bold tabular-nums">{wonFmt.format(ch.quantity)}개</span>
              </span>
            ))}
          </div>
        )}
      </td>
      <td className="px-3 py-3">
        <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${badgeStyle}`}>
          {row.reactionLabel}
        </span>
        <p className="mt-1 text-[11px] text-muted-foreground">{row.reactionHint}</p>
      </td>
    </tr>
  )
}

function DeadStockTableRow({
  row,
  maxCapital,
  onSelect,
}: {
  row: DeadStockRow
  maxCapital: number
  onSelect: () => void
}) {
  const barPct = Math.min(100, Math.round((row.tiedUpCapitalKrw / maxCapital) * 100))
  const gradeBadge =
    row.grade === 'critical_90d'
      ? 'bg-rose-100 text-rose-800'
      : row.grade === 'warning_60d'
        ? 'bg-amber-100 text-amber-900'
        : row.grade === 'overstock_180d'
          ? 'bg-orange-100 text-orange-800'
          : 'bg-slate-100 text-slate-700'

  const prescriptionStyle =
    row.prescriptionCode === 'b2b_bulk'
      ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
      : row.prescriptionCode === 'b2c_bundle'
        ? 'bg-pink-50 text-pink-800 border-pink-200'
        : row.prescriptionCode === 'gift_conversion'
          ? 'bg-teal-50 text-teal-800 border-teal-200'
          : 'bg-muted text-muted-foreground border-border'

  return (
    <tr onClick={onSelect} className="cursor-pointer transition-colors hover:bg-rose-50/30">
      <td className="max-w-[270px] px-3 py-3">
        <div className="truncate font-semibold text-foreground" title={row.productName}>
          {row.productName}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-mono">{row.sku}</span>
          {row.optionName && <span className="truncate">· {row.optionName}</span>}
        </div>
        <span className={`mt-1 inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ${gradeBadge}`}>
          {row.gradeLabel}
        </span>
      </td>
      <td className="px-3 py-3 text-xs">
        <div className="font-mono font-semibold text-foreground">{row.warehouseLocation}</div>
        {row.warehouseZones.length > 0 && (
          <div className="text-[11px] text-muted-foreground">{row.warehouseZones.join(', ')}</div>
        )}
      </td>
      <td className="px-3 py-3 text-right font-bold tabular-nums">
        {wonFmt.format(row.currentStockQty)}개
      </td>
      <td className="px-3 py-3 text-right tabular-nums">
        {row.unitCostKrw !== null ? (
          <>
            <div className="font-medium">{formatWon(row.unitCostKrw)}</div>
            <div className="text-[10px] text-muted-foreground">
              {formatUnitCostSourceLabel(row.costSource)}
            </div>
          </>
        ) : (
          <span className="text-xs text-amber-600">원가 미등록</span>
        )}
      </td>
      <td className="px-3 py-3 text-right">
        <div className="font-bold tabular-nums text-rose-700">
          {formatWon(row.tiedUpCapitalKrw)}
        </div>
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-rose-100">
          <div
            className="h-full rounded-full bg-rose-500"
            style={{ width: `${Math.max(row.tiedUpCapitalKrw > 0 ? 4 : 0, barPct)}%` }}
          />
        </div>
      </td>
      <td className="px-3 py-3 text-right text-xs tabular-nums">
        <div>
          30일: <strong>{wonFmt.format(row.sold30dQty)}</strong>
        </div>
        <div className="text-muted-foreground">90일: {wonFmt.format(row.sold90dQty)}</div>
      </td>
      <td className="px-3 py-3 text-xs">
        <div className="font-medium">{row.lastSoldDate ?? '판매이력 없음'}</div>
        {row.lastSoldChannel && (
          <div className="text-[11px] text-muted-foreground">{row.lastSoldChannel}</div>
        )}
      </td>
      <td className="px-3 py-3 text-right text-xs font-semibold tabular-nums">
        {row.estimatedClearanceMonths !== null ? (
          <span className="text-amber-700">{row.estimatedClearanceMonths}개월</span>
        ) : (
          <span className="text-rose-700">무판매(무한)</span>
        )}
      </td>
      <td className="px-3 py-3">
        <span
          className={`inline-flex rounded-md border px-2 py-1 text-[11px] font-semibold ${prescriptionStyle}`}
        >
          {row.prescriptionLabel}
        </span>
      </td>
    </tr>
  )
}

function SkuDetailDrawer({
  sku,
  detail,
  loading,
  onClose,
}: {
  sku: string
  detail: SkuIntelligenceDetail | null
  loading: boolean
  onClose: () => void
}) {
  const maxMonthSales = useMemo(
    () => Math.max(1, ...(detail?.monthlyTrend.map((m) => m.salesKrw) ?? [1])),
    [detail],
  )

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-label={`${sku} 상세 인텔리전스`}
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-xl flex-col bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b px-5 py-4">
          <div className="min-w-0">
            <div className="font-mono text-xs font-semibold text-indigo-600">{sku}</div>
            <h2 className="mt-0.5 truncate text-lg font-bold">
              {detail?.productName ?? 'SKU 상세 불러오는 중...'}
            </h2>
            {detail?.optionName && (
              <p className="text-xs text-muted-foreground">{detail.optionName}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="상세 닫기"
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {loading || !detail ? (
            <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />
              채널 판매 비중과 월별 추이·재고 정보를 불러오는 중...
            </div>
          ) : (
            <>
              {/* Warehouse & Stock Card */}
              <div className="grid grid-cols-2 gap-3 rounded-xl border bg-muted/20 p-3.5 text-xs">
                <div>
                  <div className="text-muted-foreground">창고 로케이션 / 구역</div>
                  <div className="mt-1 font-mono text-sm font-bold">{detail.warehouseLocation}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {detail.warehouseZones.join(', ') || '-'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">가용재고 / 소진 예상일</div>
                  <div className="mt-1 text-sm font-bold">
                    {wonFmt.format(detail.availableStockQty)}개
                    <span className="ml-1.5 text-xs font-semibold text-indigo-700">
                      {detail.daysOfStockRemaining !== null
                        ? `(잔여 D-${detail.daysOfStockRemaining}일)`
                        : '(판매속도 없음)'}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    재고자산 {formatWon(detail.inventoryValueKrw)}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">적용 단가원가</div>
                  <div className="mt-1 text-sm font-bold">
                    {detail.unitCostKrw !== null ? formatWon(detail.unitCostKrw) : '원가 미등록'}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {formatUnitCostSourceLabel(detail.costSource)}
                    {detail.latestImportBatchCode ? ` · 최신항차 ${detail.latestImportBatchCode}` : ''}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">입고예정 항차</div>
                  {detail.nextInboundDate ? (
                    <>
                      <div className="mt-1 text-sm font-bold text-sky-700">
                        {detail.nextInboundDate} (+{wonFmt.format(detail.nextInboundQty ?? 0)}개)
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {detail.nextInboundTitle}
                      </div>
                    </>
                  ) : (
                    <div className="mt-1 text-sm text-muted-foreground">예정된 입고 없음</div>
                  )}
                </div>
              </div>

              {/* Action Badges */}
              {(detail.recommendExpansion || detail.stockoutAlert) && (
                <div className="space-y-2">
                  {detail.recommendExpansion && (
                    <div className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50/70 p-3 text-xs text-violet-900">
                      <Rocket className="mt-0.5 size-4 shrink-0 text-violet-600" />
                      <div>
                        <div className="font-bold">타 채널 확장 추천</div>
                        <p className="mt-0.5">
                          미진출 주력 채널:{' '}
                          <strong>{detail.suggestedChannels.join(', ')}</strong>
                        </p>
                      </div>
                    </div>
                  )}
                  {detail.stockoutAlert && (
                    <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900">
                      <Flame className="mt-0.5 size-4 shrink-0 text-rose-600" />
                      <div>
                        <div className="font-bold">품절 임박 경보</div>
                        <p className="mt-0.5">
                          일평균 {detail.dailyVelocity}개 판매 중 · 현재 가용재고{' '}
                          {wonFmt.format(detail.availableStockQty)}개
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Full Channel Breakdown Table */}
              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold">
                  <PackageCheck className="size-4 text-indigo-600" />
                  쇼핑몰별 판매 비중 · 수량 · 매출
                </h3>
                {detail.channels.length === 0 ? (
                  <p className="rounded-lg border py-6 text-center text-xs text-muted-foreground">
                    선택 기간의 채널별 세분 출고 데이터가 없습니다 (월별보고 집계 기준).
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

              {/* Monthly Sales Trend Mini Chart */}
              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold">
                  <TrendingUp className="size-4 text-emerald-600" />
                  월별 확정 판매 추이 (최근 12개월)
                </h3>
                {detail.monthlyTrend.length === 0 ? (
                  <p className="rounded-lg border py-6 text-center text-xs text-muted-foreground">
                    월별 매출보고 이력이 없습니다.
                  </p>
                ) : (
                  <div className="space-y-1.5 rounded-lg border p-3">
                    {detail.monthlyTrend.map((m) => {
                      const widthPct = Math.max(
                        m.salesKrw > 0 ? 4 : 0,
                        Math.round((m.salesKrw / maxMonthSales) * 100),
                      )
                      return (
                        <div key={m.reportMonth} className="grid grid-cols-[64px_1fr_92px] items-center gap-2 text-xs">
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
            </>
          )}
        </div>
      </div>
    </div>
  )
}
