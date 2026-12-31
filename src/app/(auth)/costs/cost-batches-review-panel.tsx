'use client'

import { useCallback, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCheck,
  Clock,
  History,
  PauseCircle,
  RotateCcw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  COST_IMPORT_BATCH_STATUS_LABELS,
  COST_IMPORT_CONFIRM_STATUS_LABELS,
  COST_IMPORT_LOADING_TYPE_LABELS,
  type CostImportBatchItemView,
  type CostImportBatchSummaryRow,
  type CostImportGlobalSummary,
  type CostImportLoadingType,
  type CostImportSkuTimelineEntry,
} from '@/lib/costs/cost-import-types'

type AnomalyFilter = 'all' | 'anomalies' | 'spike' | 'drop' | 'new_product' | 'multi_batch'
type ConfirmFilter = 'all' | 'pending' | 'confirmed' | 'held'

function formatKrw(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-'
  return `₩${Math.round(value).toLocaleString('ko-KR')}`
}

function formatNum(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-'
  return value.toLocaleString('ko-KR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

function loadingTypeBadgeClass(type: CostImportLoadingType): string {
  if (type === 'bulk_manual') return 'border-emerald-200 bg-emerald-50 text-emerald-800'
  if (type === 'ssj_separate') return 'border-violet-200 bg-violet-50 text-violet-800'
  return 'border-slate-200 bg-slate-100 text-slate-700'
}

function confirmBadgeClass(status: string): string {
  if (status === 'confirmed') return 'border-emerald-200 bg-emerald-50 text-emerald-800'
  if (status === 'held') return 'border-amber-300 bg-amber-50 text-amber-900'
  return 'border-slate-200 bg-slate-50 text-slate-700'
}

export function CostBatchesReviewPanel({
  initialBatches,
  initialSummary,
  initialItems,
  canEdit,
  initialBatchCode,
}: {
  initialBatches: CostImportBatchSummaryRow[]
  initialSummary: CostImportGlobalSummary
  initialItems: CostImportBatchItemView[]
  canEdit: boolean
  initialBatchCode?: string
}) {
  const router = useRouter()
  const [batches, setBatches] = useState<CostImportBatchSummaryRow[]>(initialBatches)
  const [summary, setSummary] = useState<CostImportGlobalSummary>(initialSummary)
  const [items, setItems] = useState<CostImportBatchItemView[]>(initialItems)
  const [selectedBatchId, setSelectedBatchId] = useState<string>(() => {
    if (!initialBatchCode) return 'all'
    const matched = initialBatches.find((b) => b.batchCode === initialBatchCode)
    return matched ? matched.id : 'all'
  })
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>('all')
  const [confirmFilter, setConfirmFilter] = useState<ConfirmFilter>('all')
  const [searchText, setSearchText] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [visibleLimit, setVisibleLimit] = useState<number>(100)
  const [timelineTarget, setTimelineTarget] = useState<{
    sku: string
    productName: string
    entries: CostImportSkuTimelineEntry[]
  } | null>(null)
  const [isMutating, startTransition] = useTransition()

  const activeBatch = useMemo(
    () => (selectedBatchId === 'all' ? null : batches.find((b) => b.id === selectedBatchId) ?? null),
    [batches, selectedBatchId],
  )

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    return items.filter((item) => {
      if (selectedBatchId !== 'all' && item.batchId !== selectedBatchId) return false
      if (confirmFilter !== 'all' && item.confirmStatus !== confirmFilter) return false

      const flags = new Set(item.anomalyFlags)
      if (anomalyFilter === 'anomalies') {
        if (
          !flags.has('cost_spike_10pct')
          && !flags.has('cost_drop_10pct')
          && !flags.has('new_product_no_prev_cost')
        ) {
          return false
        }
      } else if (anomalyFilter === 'spike' && !flags.has('cost_spike_10pct')) {
        return false
      } else if (anomalyFilter === 'drop' && !flags.has('cost_drop_10pct')) {
        return false
      } else if (anomalyFilter === 'new_product' && !flags.has('new_product_no_prev_cost')) {
        return false
      } else if (anomalyFilter === 'multi_batch' && item.skuBatchCount < 2) {
        return false
      }

      if (q) {
        const hay = [
          item.sku,
          item.productName,
          item.optionName ?? '',
          item.boxNo ?? '',
          item.palletTag ?? '',
          item.batchCode,
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }

      return true
    })
  }, [items, selectedBatchId, confirmFilter, anomalyFilter, searchText])

  const displayedItems = useMemo(
    () => (visibleLimit > 0 ? filteredItems.slice(0, visibleLimit) : filteredItems),
    [filteredItems, visibleLimit],
  )

  const allDisplayedSelected =
    displayedItems.length > 0 && displayedItems.every((item) => selectedIds.has(item.id))

  const selectedFilteredIds = useMemo(
    () => filteredItems.filter((item) => selectedIds.has(item.id)).map((item) => item.id),
    [filteredItems, selectedIds],
  )

  const refreshData = useCallback(async () => {
    const res = await fetch('/api/costs/batches', { cache: 'no-store' })
    if (!res.ok) return
    const data = (await res.json()) as {
      batches?: CostImportBatchSummaryRow[]
      summary?: CostImportGlobalSummary
      items?: CostImportBatchItemView[]
    }
    if (data.batches) setBatches(data.batches)
    if (data.summary) setSummary(data.summary)
    if (data.items) setItems(data.items)
    router.refresh()
  }, [router])

  const runConfirmAction = useCallback(
    (payload: {
      action: 'confirm' | 'hold' | 'pending'
      itemIds?: string[]
      batchId?: string
      confirmPrompt?: string
    }) => {
      if (!canEdit) {
        toast.error('품목·원가 수정 권한이 없습니다.')
        return
      }
      if (payload.confirmPrompt && !window.confirm(payload.confirmPrompt)) {
        return
      }
      startTransition(async () => {
        try {
          const res = await fetch('/api/costs/batches/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: payload.action,
              ...(payload.itemIds ? { itemIds: payload.itemIds } : {}),
              ...(payload.batchId ? { batchId: payload.batchId } : {}),
            }),
          })
          const body = (await res.json().catch(() => ({}))) as {
            ok?: boolean
            error?: string
            message?: string
          }
          if (!res.ok || !body.ok) {
            toast.error(body.error ?? '원가 확정 처리에 실패했습니다.')
            return
          }
          toast.success(body.message ?? '처리되었습니다.')
          setSelectedIds(new Set())
          await refreshData()
        } catch {
          toast.error('네트워크 오류로 원가 확정 요청에 실패했습니다.')
        }
      })
    },
    [canEdit, refreshData],
  )

  const openSkuTimeline = useCallback(
    (sku: string, productName: string) => {
      const localEntries: CostImportSkuTimelineEntry[] = items
        .filter((it) => it.sku === sku)
        .sort((a, b) => {
          const dateA = a.arrivalDate ?? ''
          const dateB = b.arrivalDate ?? ''
          if (dateA !== dateB) return dateA.localeCompare(dateB)
          if (a.batchCode !== b.batchCode) return a.batchCode.localeCompare(b.batchCode)
          return a.lineNo - b.lineNo
        })
        .map((it) => ({
          itemId: it.id,
          batchId: it.batchId,
          batchCode: it.batchCode,
          batchTitle: it.batchTitle,
          arrivalDate: it.arrivalDate,
          loadingType: it.loadingType,
          isProvisional: it.isProvisional,
          lineNo: it.lineNo,
          boxNo: it.boxNo,
          palletTag: it.palletTag,
          sku: it.sku,
          productName: it.productName,
          optionName: it.optionName,
          quantity: it.quantity,
          allocatedCbm: it.allocatedCbm,
          exchangeRate: it.exchangeRate,
          unitPriceCny: it.unitPriceCny,
          unitPriceKrw: it.unitPriceKrw,
          cnShippingUnitKrw: it.cnShippingUnitKrw,
          krLogisticsUnitKrw: it.krLogisticsUnitKrw,
          calculatedUnitCostKrw: it.calculatedUnitCostKrw,
          previousUnitCostKrw: it.previousUnitCostKrw,
          diffKrw: it.diffKrw,
          diffPct: it.diffPct,
          anomalyFlags: it.anomalyFlags,
          anomalyNote: it.anomalyNote,
          confirmStatus: it.confirmStatus,
          confirmedAt: it.confirmedAt,
          confirmedBy: it.confirmedBy,
        }))
      setTimelineTarget({ sku, productName, entries: localEntries })
    },
    [items],
  )

  const toggleAllDisplayed = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allDisplayedSelected) {
        for (const it of displayedItems) next.delete(it.id)
      } else {
        for (const it of displayedItems) next.add(it.id)
      }
      return next
    })
  }

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="space-y-4" data-testid="cost-batches-review-panel">
      {/* Header & Safety Notice */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-4">
        <div className="space-y-1">
          <h2 className="text-lg font-bold">회차별 수입원가 검토·확정</h2>
          <p className="text-xs text-muted-foreground">
            신규 등록된 수입원가 회차는 모두 <strong>미확정(검토대기)</strong> 상태로 보관되며,
            담당자가 <strong>[확정]</strong> 버튼을 눌러 승인할 때만 품목 마스터 원가(
            <code className="rounded bg-muted px-1">works 신규 원가</code>)에 반영됩니다.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-700">
            <TrendingUp className="size-3.5" />
            급등 +10%↑ {summary.spikeCount.toLocaleString('ko-KR')}건
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
            <TrendingDown className="size-3.5" />
            절감 -10%↓ {summary.dropCount.toLocaleString('ko-KR')}건
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700">
            <Sparkles className="size-3.5" />
            신상 {summary.newProductCount.toLocaleString('ko-KR')}건
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700">
            정상 {summary.normalCount.toLocaleString('ko-KR')}건
          </span>
        </div>
      </div>

      {/* Batch Summary Cards Bar */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => {
            setSelectedBatchId('all')
            setVisibleLimit(100)
          }}
          className={`flex flex-col justify-between rounded-lg border p-3 text-left transition ${
            selectedBatchId === 'all'
              ? 'border-primary bg-primary/5 ring-1 ring-primary'
              : 'bg-background hover:border-foreground/30'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-bold">
              전체 ({summary.batchCount}항차 {summary.totalItems.toLocaleString('ko-KR')}건)
            </span>
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
              미확정 {summary.pendingCount}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>확정 {summary.confirmedCount}건</span>
            <span>보류 {summary.heldCount}건</span>
            <span>복수입고 SKU {summary.multiBatchSkuCount}종</span>
          </div>
        </button>

        {batches.map((batch) => {
          const isSelected = selectedBatchId === batch.id
          const confirmedRatio =
            batch.itemCount > 0 ? Math.round((batch.confirmedCount / batch.itemCount) * 100) : 0
          return (
            <button
              key={batch.id}
              type="button"
              onClick={() => {
                setSelectedBatchId(batch.id)
                setVisibleLimit(200)
              }}
              data-batch-card={batch.batchCode}
              className={`flex flex-col justify-between rounded-lg border p-3 text-left transition ${
                isSelected
                  ? 'border-primary bg-primary/5 ring-1 ring-primary'
                  : 'bg-background hover:border-foreground/30'
              }`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-mono text-xs font-bold">{batch.batchCode}</span>
                  <div className="flex flex-wrap items-center gap-1">
                    <span
                      className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium ${loadingTypeBadgeClass(
                        batch.loadingType,
                      )}`}
                    >
                      {COST_IMPORT_LOADING_TYPE_LABELS[batch.loadingType]}
                    </span>
                    {batch.isProvisional && (
                      <span className="inline-flex rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-800">
                        잠정 정산(남화 정산 전)
                      </span>
                    )}
                  </div>
                </div>
                <div className="truncate text-[11px] text-muted-foreground" title={batch.title}>
                  {batch.arrivalDate ? `${batch.arrivalDate} · ` : ''}
                  {batch.title}
                </div>
              </div>

              <div className="mt-2 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                  <span>
                    CBM {formatNum(batch.totalBlCbm, 2)} · 배부{' '}
                    {formatKrw(batch.allocatedLogisticsAd1Krw)}
                  </span>
                  <span className="font-medium text-foreground">
                    {batch.confirmedCount}/{batch.itemCount} 확정
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${confirmedRatio}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span className="text-muted-foreground">
                    {COST_IMPORT_BATCH_STATUS_LABELS[batch.status]}
                  </span>
                  {batch.spikeCount > 0 && (
                    <span className="font-medium text-red-600">급등 {batch.spikeCount}</span>
                  )}
                  {batch.dropCount > 0 && (
                    <span className="font-medium text-emerald-700">절감 {batch.dropCount}</span>
                  )}
                  {batch.newProductCount > 0 && (
                    <span className="font-medium text-blue-700">신상 {batch.newProductCount}</span>
                  )}
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {/* Filter Chips & Search & Bulk Action Bar */}
      <div className="space-y-3 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', '전체'],
              ['anomalies', '특이사항만'],
              ['spike', '급등 +10%↑'],
              ['drop', '절감 -10%↓'],
              ['new_product', '신상(기존원가 없음)'],
              ['multi_batch', '복수입고 비교'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setAnomalyFilter(key)}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                anomalyFilter === key
                  ? 'border-foreground bg-foreground text-background'
                  : 'border-border bg-background text-foreground hover:bg-muted'
              }`}
            >
              {label}
            </button>
          ))}

          <span className="mx-1 h-4 w-px bg-border" aria-hidden />

          {(
            [
              ['all', '전체상태'],
              ['pending', '미확정(검토대기)'],
              ['confirmed', '확정완료'],
              ['held', '보류'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setConfirmFilter(key)}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                confirmFilter === key
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[260px] flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="SKU, 상품명, 옵션, 박스번호, 항차코드 검색"
              className="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">
              필터 결과 <strong className="text-foreground">{filteredItems.length.toLocaleString('ko-KR')}</strong>건
            </span>
            {canEdit && (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={isMutating || selectedFilteredIds.length === 0}
                  onClick={() =>
                    runConfirmAction({
                      action: 'confirm',
                      itemIds: selectedFilteredIds,
                      confirmPrompt: `선택한 ${selectedFilteredIds.length}개 품목의 산출원가를 확정하고 마스터 원가에 반영할까요?`,
                    })
                  }
                >
                  <Check className="size-3.5" />
                  선택 확정{selectedFilteredIds.length > 0 ? ` (${selectedFilteredIds.length})` : ''}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isMutating || selectedFilteredIds.length === 0}
                  onClick={() =>
                    runConfirmAction({
                      action: 'hold',
                      itemIds: selectedFilteredIds,
                    })
                  }
                >
                  <PauseCircle className="size-3.5" />
                  선택 보류
                </Button>
                {activeBatch && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={
                      isMutating
                      || activeBatch.pendingCount + activeBatch.heldCount === 0
                    }
                    onClick={() =>
                      runConfirmAction({
                        action: 'confirm',
                        batchId: activeBatch.id,
                        confirmPrompt: `${activeBatch.batchCode} 회차의 미확정/보류 품목 ${activeBatch.pendingCount + activeBatch.heldCount}건 전체를 확정하고 마스터 원가에 반영할까요?${activeBatch.isProvisional ? '\n(주의: 잠정 정산 항차입니다)' : ''}`,
                      })
                    }
                  >
                    <CheckCheck className="size-3.5" />
                    이 회차 전체 확정 ({activeBatch.batchCode})
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Items Table */}
      <div className="overflow-x-auto rounded-lg border bg-background">
        <table className="min-w-[1160px] w-full text-xs">
          <thead className="sticky top-0 z-[1] border-b bg-muted/80 text-left text-[11px] font-semibold text-muted-foreground">
            <tr>
              <th className="w-9 px-2.5 py-2.5 text-center">
                <input
                  type="checkbox"
                  checked={allDisplayedSelected}
                  onChange={toggleAllDisplayed}
                  aria-label="표시된 행 전체 선택"
                  className="size-4 accent-foreground"
                />
              </th>
              <th className="w-40 px-2.5 py-2.5">회차 · 적재방식</th>
              <th className="min-w-[210px] px-2.5 py-2.5">SKU · 상품명 · 옵션</th>
              <th className="w-28 px-2.5 py-2.5 text-right">수량 · 할당CBM</th>
              <th className="min-w-[240px] px-2.5 py-2.5">단가 구성 → 산출원가</th>
              <th className="w-36 px-2.5 py-2.5 text-right">기존 원가 대비</th>
              <th className="min-w-[230px] px-2.5 py-2.5">특이사항 · 사유 요약</th>
              <th className="w-44 px-2.5 py-2.5 text-right">상태 · 승인</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {displayedItems.length === 0 ? (
              <tr>
                <td colSpan={8} className="h-36 text-center text-sm text-muted-foreground">
                  조건에 맞는 수입원가 항목이 없습니다.
                </td>
              </tr>
            ) : (
              displayedItems.map((item) => {
                const flags = new Set(item.anomalyFlags)
                const isSpike = flags.has('cost_spike_10pct')
                const isDrop = flags.has('cost_drop_10pct')
                const isNew = flags.has('new_product_no_prev_cost')
                const isNoPallet = flags.has('no_pallet_savings')

                return (
                  <tr
                    key={item.id}
                    data-cost-item-id={item.id}
                    className={`transition hover:bg-muted/35 ${
                      item.confirmStatus === 'confirmed'
                        ? 'bg-emerald-50/25'
                        : isSpike
                          ? 'bg-red-50/25'
                          : ''
                    }`}
                  >
                    <td className="px-2.5 py-2.5 text-center align-top">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(item.id)}
                        onChange={() => toggleRow(item.id)}
                        aria-label={`${item.sku} ${item.productName} 선택`}
                        className="size-4 accent-foreground"
                      />
                    </td>

                    <td className="px-2.5 py-2.5 align-top">
                      <div className="font-mono text-[11px] font-semibold">{item.batchCode}</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <span
                          className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium ${loadingTypeBadgeClass(
                            item.loadingType,
                          )}`}
                        >
                          {COST_IMPORT_LOADING_TYPE_LABELS[item.loadingType]}
                        </span>
                        {item.isProvisional && (
                          <span className="inline-flex rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-800">
                            잠정
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[10px] text-muted-foreground">
                        {item.arrivalDate ?? '-'} · #{item.lineNo}
                        {item.boxNo ? ` · BOX ${item.boxNo}` : ''}
                      </div>
                      {item.palletTag && (
                        <div className="text-[10px] text-muted-foreground">{item.palletTag}</div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span data-no-translate className="font-mono text-[11px] font-semibold text-foreground">
                          {item.sku}
                        </span>
                        {item.skuBatchCount > 1 && (
                          <button
                            type="button"
                            onClick={() => openSkuTimeline(item.sku, item.productName)}
                            className="inline-flex items-center gap-0.5 rounded-full border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                          >
                            <History className="size-2.5" />
                            복수입고 {item.skuBatchCount}회
                          </button>
                        )}
                        {!item.productId && (
                          <span className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-600">
                            마스터 미등록
                          </span>
                        )}
                      </div>
                      <div data-no-translate className="mt-0.5 font-medium text-foreground">
                        {item.productName}
                      </div>
                      {item.optionName && (
                        <div data-no-translate className="text-[11px] text-muted-foreground">
                          {item.optionName}
                        </div>
                      )}
                      {item.priceSource && (
                        <div className="mt-0.5 text-[10px] text-muted-foreground">
                          근거: {item.priceSource}
                        </div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 text-right align-top tabular-nums">
                      <div className="font-semibold text-foreground">
                        {item.quantity.toLocaleString('ko-KR')}개
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        CBM {formatNum(item.allocatedCbm, 4)}
                      </div>
                      {item.boxCount != null && (
                        <div className="text-[10px] text-muted-foreground">
                          {item.boxCount}박스
                        </div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 align-top tabular-nums">
                      <div className="text-[11px] text-muted-foreground">
                        외화 ¥{formatNum(item.unitPriceCny, 2)} × {formatNum(item.exchangeRate, 1)} ={' '}
                        <strong className="text-foreground">{formatKrw(item.unitPriceKrw)}</strong>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        중운 {formatKrw(item.cnShippingUnitKrw)} + 한물류{' '}
                        <strong className="text-foreground">
                          {formatKrw(item.krLogisticsUnitKrw)}
                        </strong>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs">
                        <span className="text-[10px] text-muted-foreground">산출원가</span>
                        <span className="rounded bg-slate-900 px-1.5 py-0.5 font-bold text-white">
                          {formatKrw(item.calculatedUnitCostKrw)}
                        </span>
                      </div>
                    </td>

                    <td className="px-2.5 py-2.5 text-right align-top tabular-nums">
                      <div className="text-[11px] text-muted-foreground">
                        기존 {formatKrw(item.previousUnitCostKrw)}
                      </div>
                      {item.diffKrw !== null ? (
                        <div
                          className={`mt-0.5 font-semibold ${
                            item.diffKrw > 0
                              ? 'text-red-600'
                              : item.diffKrw < 0
                                ? 'text-emerald-700'
                                : 'text-muted-foreground'
                          }`}
                        >
                          {item.diffKrw > 0 ? '+' : ''}
                          {formatKrw(item.diffKrw)}
                        </div>
                      ) : (
                        <div className="mt-0.5 text-[11px] text-blue-700">신규 원가</div>
                      )}
                      {item.diffPct !== null && (
                        <div
                          className={`text-[11px] font-semibold ${
                            item.diffPct >= 10
                              ? 'text-red-600'
                              : item.diffPct <= -10
                                ? 'text-emerald-700'
                                : 'text-muted-foreground'
                          }`}
                        >
                          ({item.diffPct > 0 ? '+' : ''}
                          {item.diffPct.toFixed(1)}%)
                        </div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 align-top">
                      <div className="flex flex-wrap gap-1">
                        {isSpike && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                            <AlertTriangle className="size-3" />
                            급등 (+10% 이상)
                          </span>
                        )}
                        {isDrop && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            <TrendingDown className="size-3" />
                            {isNoPallet || item.loadingType === 'bulk_manual'
                              ? '무파레트 절감 (-10%↓)'
                              : '단가 절감 (-10%↓)'}
                          </span>
                        )}
                        {!isDrop && isNoPallet && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800">
                            무파레트 절감
                          </span>
                        )}
                        {isNew && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                            <Sparkles className="size-3" />
                            신상 / 기존원가 없음
                          </span>
                        )}
                        {!isSpike && !isDrop && !isNew && !isNoPallet && (
                          <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600">
                            정상 변동
                          </span>
                        )}
                      </div>
                      {item.anomalyNote && (
                        <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                          {item.anomalyNote}
                        </p>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 text-right align-top">
                      <div className="flex flex-col items-end gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${confirmBadgeClass(
                            item.confirmStatus,
                          )}`}
                        >
                          {item.confirmStatus === 'confirmed' ? (
                            <Check className="size-3" />
                          ) : item.confirmStatus === 'held' ? (
                            <PauseCircle className="size-3" />
                          ) : (
                            <Clock className="size-3" />
                          )}
                          {COST_IMPORT_CONFIRM_STATUS_LABELS[item.confirmStatus]}
                        </span>

                        {item.confirmedAt && (
                          <span className="text-[10px] text-muted-foreground">
                            {item.confirmedBy ? `${item.confirmedBy} · ` : ''}
                            {new Date(item.confirmedAt).toLocaleDateString('ko-KR')}
                          </span>
                        )}

                        <div className="flex flex-wrap justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => openSkuTimeline(item.sku, item.productName)}
                            className="inline-flex items-center gap-0.5 rounded border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                          >
                            <History className="size-3" />
                            추이 보기
                          </button>

                          {canEdit && item.confirmStatus !== 'confirmed' && (
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() =>
                                runConfirmAction({
                                  action: 'confirm',
                                  itemIds: [item.id],
                                })
                              }
                              className="inline-flex items-center gap-0.5 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <Check className="size-3" />
                              확정
                            </button>
                          )}

                          {canEdit && item.confirmStatus === 'pending' && (
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() =>
                                runConfirmAction({
                                  action: 'hold',
                                  itemIds: [item.id],
                                })
                              }
                              className="inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                            >
                              보류
                            </button>
                          )}

                          {canEdit && item.confirmStatus !== 'pending' && (
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() =>
                                runConfirmAction({
                                  action: 'pending',
                                  itemIds: [item.id],
                                })
                              }
                              className="inline-flex items-center gap-0.5 rounded border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted disabled:opacity-50"
                              title="검토대기로 되돌리기"
                            >
                              <RotateCcw className="size-3" />
                              되돌리기
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination / Show More Bar */}
      {filteredItems.length > displayedItems.length && (
        <div className="flex items-center justify-center gap-2 py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setVisibleLimit((prev) => prev + 150)}
          >
            더 보기 ({displayedItems.length} / {filteredItems.length}건)
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setVisibleLimit(0)}>
            전체 {filteredItems.length}건 모두 표시
          </Button>
        </div>
      )}

      {/* SKU Multi-Batch Timeline Modal */}
      {timelineTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sku-cost-timeline-title"
          onClick={() => setTimelineTarget(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-lg border bg-background shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-4 py-3">
              <div>
                <h3 id="sku-cost-timeline-title" className="text-base font-bold">
                  회차별 입고원가 변동 타임라인
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <span data-no-translate className="font-mono font-semibold text-foreground">
                    {timelineTarget.sku}
                  </span>{' '}
                  · <span data-no-translate>{timelineTarget.productName}</span> (
                  {timelineTarget.entries.length}건)
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => setTimelineTarget(null)}
                aria-label="타임라인 닫기"
              >
                <X />
              </Button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              {/* Compact Visual Progression Strip */}
              {timelineTarget.entries.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-md border bg-muted/40 p-3 text-xs">
                  {timelineTarget.entries.map((entry, idx) => (
                    <div key={entry.itemId} className="inline-flex items-center gap-1.5">
                      {idx > 0 && <ArrowRight className="size-3.5 text-muted-foreground" />}
                      <span className="inline-flex items-center gap-1 rounded border bg-background px-2 py-1">
                        <span className="font-mono text-[11px] font-semibold">
                          {entry.batchCode}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          ({COST_IMPORT_LOADING_TYPE_LABELS[entry.loadingType]})
                        </span>
                        <strong className="text-foreground">
                          {formatKrw(entry.calculatedUnitCostKrw)}
                        </strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-xs">
                  <thead className="border-b bg-muted/60 text-left text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">입고일 · 회차</th>
                      <th className="px-3 py-2">적재방식 · 박스</th>
                      <th className="px-3 py-2 text-right">수량</th>
                      <th className="px-3 py-2 text-right">매입(₩)</th>
                      <th className="px-3 py-2 text-right">국내물류(₩)</th>
                      <th className="px-3 py-2 text-right">산출원가</th>
                      <th className="px-3 py-2 text-right">기존대비</th>
                      <th className="px-3 py-2 text-right">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y tabular-nums">
                    {timelineTarget.entries.map((entry) => (
                      <tr key={entry.itemId}>
                        <td className="px-3 py-2">
                          <div className="font-mono font-semibold">{entry.batchCode}</div>
                          <div className="text-[10px] text-muted-foreground">
                            {entry.arrivalDate ?? '-'}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium ${loadingTypeBadgeClass(
                              entry.loadingType,
                            )}`}
                          >
                            {COST_IMPORT_LOADING_TYPE_LABELS[entry.loadingType]}
                          </span>
                          {entry.boxNo && (
                            <div className="mt-0.5 text-[10px] text-muted-foreground">
                              BOX {entry.boxNo}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {entry.quantity.toLocaleString('ko-KR')}개
                        </td>
                        <td className="px-3 py-2 text-right">{formatKrw(entry.unitPriceKrw)}</td>
                        <td className="px-3 py-2 text-right">
                          {formatKrw(entry.krLogisticsUnitKrw)}
                        </td>
                        <td className="px-3 py-2 text-right font-bold">
                          {formatKrw(entry.calculatedUnitCostKrw)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {entry.diffPct !== null ? (
                            <span
                              className={
                                entry.diffPct >= 10
                                  ? 'font-semibold text-red-600'
                                  : entry.diffPct <= -10
                                    ? 'font-semibold text-emerald-700'
                                    : 'text-muted-foreground'
                              }
                            >
                              {entry.diffPct > 0 ? '+' : ''}
                              {entry.diffPct.toFixed(1)}%
                            </span>
                          ) : (
                            <span className="text-blue-700">신상</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${confirmBadgeClass(
                              entry.confirmStatus,
                            )}`}
                          >
                            {COST_IMPORT_CONFIRM_STATUS_LABELS[entry.confirmStatus]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
