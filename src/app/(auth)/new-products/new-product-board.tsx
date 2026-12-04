'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Dialog } from '@base-ui/react/dialog'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
  ExternalLink,
  FileText,
  ImageIcon,
  LayoutTemplate,
  Loader2,
  PackageSearch,
  PencilLine,
  Plus,
  Save,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PurchasingUrlCollector } from '@/components/purchasing-url-collector'
import { Input } from '@/components/ui/input'
import { Pagination } from '@/components/ui/pagination'
import { cn } from '@/lib/utils'
import { ProductImageGalleryButton } from '@/components/purchasing-product-image'
import { createNewProductDetailLoader } from '@/lib/new-products/detail-loader'
import type { CnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import type { DaouWorksSourceData } from '@/lib/new-products/daou-works-import'
import { calculateSalesPrices } from '@/lib/new-products/price-calculator'
import type {
  NewProductAttachment,
  NewProductEditorLayout,
  NewProductEditorSection,
  NewProductItem,
  NewProductOptionDetail,
  NewProductStage,
  NewProductStageTone,
  NewProductSummary,
  NewProductSummarySort,
  NewProductSummarySortDirection,
} from '@/lib/new-products/workflow'
import {
  createNewProductAction,
  deleteNewProductAction,
  deleteNewProductsAction,
  moveNewProductsAction,
  saveNewProductEditorLayoutAction,
  saveNewProductStagesAction,
  updateNewProductAction,
} from './actions'
import { ProductLinkPanel } from '@/components/product-linking/product-link-panel'
import { WorksSyncDialog } from './works-sync-dialog'
import { WorksAssetPanel } from './works-asset-panel'

type Props = {
  initialItemId?: string
  initialStages: NewProductStage[]
  initialLayout: NewProductEditorLayout
  canManageSettings: boolean
  canEdit: boolean
  exchangeRate: CnyKrwReferenceRate
}

const sectionLabels: Record<NewProductEditorSection, string> = {
  progress: '진행 상태',
  basic: '기본 상품 정보',
  attachments: '이미지 및 품질표시 파일',
  notice: '상품정보고시',
  package: '패키지·등록 준비',
  pricing: '원가 및 판매가 계산',
}

const toneClasses: Record<NewProductStageTone, string> = {
  slate: 'bg-slate-100 text-slate-700',
  blue: 'bg-blue-100 text-blue-700',
  violet: 'bg-violet-100 text-violet-700',
  cyan: 'bg-cyan-100 text-cyan-700',
  amber: 'bg-amber-100 text-amber-800',
  orange: 'bg-orange-100 text-orange-700',
  indigo: 'bg-indigo-100 text-indigo-700',
  purple: 'bg-purple-100 text-purple-700',
  rose: 'bg-rose-100 text-rose-700',
  teal: 'bg-teal-100 text-teal-700',
  sky: 'bg-sky-100 text-sky-700',
  lime: 'bg-lime-100 text-lime-800',
  emerald: 'bg-emerald-100 text-emerald-700',
  green: 'bg-green-100 text-green-700',
  red: 'bg-red-100 text-red-700',
}

export function NewProductBoard({ initialItemId, initialStages, initialLayout, canManageSettings, canEdit, exchangeRate }: Props) {
  const router = useRouter()
  const [selectedStageIds, setSelectedStageIds] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [summaries, setSummaries] = useState<NewProductSummary[]>([])
  const [total, setTotal] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(initialItemId ?? null)
  const [item, setItem] = useState<NewProductItem | null>(null)
  const [mode, setMode] = useState<'view' | 'create'>('view')
  const [editorRevision, setEditorRevision] = useState(0)
  const [dataRevision, setDataRevision] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  const [layout, setLayout] = useState(initialLayout)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [sortBy, setSortBy] = useState<NewProductSummarySort>('updatedAt')
  const [sortDirection, setSortDirection] = useState<NewProductSummarySortDirection>('desc')
  const detailLoader = useMemo(() => createNewProductDetailLoader(), [])
  const detailIntentTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (detailIntentTimer.current) clearTimeout(detailIntentTimer.current); detailLoader.clear() }, [detailLoader])
  function prepareProduct(id: string) {
    if (detailIntentTimer.current) clearTimeout(detailIntentTimer.current)
    detailIntentTimer.current = setTimeout(() => { void detailLoader.load(id).catch(() => {}) }, 120)
  }

  const showProduct = useCallback((id: string) => {
    setMode('view')
    setSelectedId(id)
    setItem((current) => current?.id === id ? current : detailLoader.peek(id))
  }, [detailLoader])

  function showProductList() {
    setMode('view')
    setSelectedId(null)
    setItem(null)
  }

  useEffect(() => {
    function handlePopState(event: PopStateEvent) {
      const itemId = event.state?.newProductItemId
      if (typeof itemId === 'string') {
        showProduct(itemId)
        return
      }
      showProductList()
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [showProduct])

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      if (selectedStageIds.length === 0 && !query.trim()) {
        setSummaries([])
        setTotal(0)
        setListLoading(false)
        return
      }
      setListLoading(true)
      const params = new URLSearchParams()
      selectedStageIds.forEach((stageId) => params.append('stageId', stageId))
      if (query.trim()) params.set('query', query.trim())
      params.set('page', String(page))
      params.set('pageSize', String(pageSize))
      params.set('sortBy', sortBy)
      params.set('sortDirection', sortDirection)
      try {
        const response = await fetch(`/api/new-products/items?${params.toString()}`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        const result = await response.json() as { summaries?: NewProductSummary[]; total?: number; error?: string }
        if (!response.ok) throw new Error(result.error || '상품을 불러오지 못했습니다.')
        const nextSummaries = result.summaries ?? []
        const nextTotal = result.total ?? 0
        const lastPage = Math.max(1, Math.ceil(nextTotal / pageSize))
        setTotal(nextTotal)
        if (page > lastPage) {
          setPage(lastPage)
          return
        }
        setSummaries(nextSummaries)
        if (mode === 'view') {
          setSelectedId((current) => current && nextSummaries.some((summary) => summary.id === current)
            ? current
            : null)
        }
      } catch (error) {
        if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : '상품을 불러오지 못했습니다.')
      } finally {
        if (!controller.signal.aborted) setListLoading(false)
      }
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [dataRevision, mode, page, pageSize, query, selectedStageIds, sortBy, sortDirection])

  useEffect(() => {
    if (mode !== 'view' || !selectedId) return
    let active = true
    void detailLoader.load(selectedId)
      .then((item) => { if (active) setItem(item) })
      .catch((error: unknown) => {
        if (active) toast.error(error instanceof Error ? error.message : '상품 상세를 불러오지 못했습니다.')
      })
    return () => { active = false }
  }, [dataRevision, mode, selectedId, detailLoader])

  useEffect(() => {
    const refreshAttachments = () => { detailLoader.clear(); setDataRevision((value) => value + 1) }
    window.addEventListener('new-product-attachments-imported', refreshAttachments)
    return () => window.removeEventListener('new-product-attachments-imported', refreshAttachments)
  }, [detailLoader])

  const detailLoading = mode === 'view' && Boolean(selectedId) && item?.id !== selectedId
  const hasSearchQuery = Boolean(query.trim())
  const selectedStageName = selectedStageIds.length === 0 && hasSearchQuery
    ? '검색 결과'
    : selectedStageIds.length === initialStages.length
    ? '전체 상태'
    : selectedStageIds.length === 1
      ? initialStages.find((stage) => stage.id === selectedStageIds[0])?.name ?? '선택 단계'
      : `${selectedStageIds.length}개 단계`

  function selectProduct(id: string) {
    if (!id) return
    if (detailIntentTimer.current) clearTimeout(detailIntentTimer.current)
    window.history.pushState(
      { ...window.history.state, newProductItemId: id },
      '',
      window.location.href,
    )
    showProduct(id)
  }

  function startNewProduct() {
    setSelectedStageIds([])
    setQuery('')
    setPage(1)
    setMode('create')
    setSelectedId(null)
    setItem(null)
    setEditorRevision((current) => current + 1)
  }

  function changeStageFilter(stageIds: string[]) {
    setSelectedStageIds(stageIds)
    setPage(1)
    setMode('view')
    setSelectedId(null)
    setItem(null)
  }

  function closeEditor() {
    if (selectedId && window.history.state?.newProductItemId === selectedId) {
      window.history.back()
      return
    }
    showProductList()
  }

  function reloadItem(id: string) {
    detailLoader.clear()
    setMode('view')
    setSelectedId(id)
    setItem(null)
    setDataRevision((current) => current + 1)
    router.refresh()
  }

  function handleDeleted() {
    detailLoader.clear()
    setMode('view')
    setSelectedId(null)
    setItem(null)
    setDataRevision((current) => current + 1)
    router.refresh()
  }

  function handleSummaryStageChanged(itemId: string, stageId: string) {
    detailLoader.clear()
    const stage = initialStages.find((candidate) => candidate.id === stageId)
    if (!stage) return

    setSummaries((current) => current.map((summary) => summary.id === itemId
      ? {
        ...summary,
        stageId: stage.id,
        stageName: stage.name,
        stageTone: stage.tone,
        updatedAt: new Date().toISOString(),
      }
      : summary))
    setDataRevision((current) => current + 1)
    router.refresh()
  }

  function changeSummarySort(nextSort: NewProductSummarySort) {
    setPage(1)
    if (sortBy === nextSort) {
      setSortDirection((current) => current === 'asc' ? 'desc' : 'asc')
      return
    }
    setSortBy(nextSort)
    setSortDirection(nextSort === 'status' || nextSort === 'productName' ? 'asc' : 'desc')
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-background p-3 shadow-sm">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-end">
          <ToolbarField label="상태별 보기" className="xl:w-64">
            <StageMultiSelect stages={initialStages} selectedIds={selectedStageIds} onChange={changeStageFilter} />
          </ToolbarField>

          <ToolbarField label="상품 검색" className="xl:w-64">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setPage(1)
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || !query.trim()) return
                  event.preventDefault()
                  closeEditor()
                }}
                placeholder="상품명·번호·비고·주문서번호"
                className="pl-8"
              />
            </div>
          </ToolbarField>

          <div className="flex flex-1 flex-wrap justify-end gap-2">
            <PurchasingUrlCollector onUrlsChanged={() => { detailLoader.clear(); setDataRevision(current => current + 1) }} />
            {(mode === 'create' || selectedId) && <Button variant="outline" onClick={closeEditor}><PackageSearch />{mode === 'create' ? '등록 닫기' : '상품 목록'}</Button>}
            {canManageSettings && <StageSettingsDialog stages={initialStages} onSaved={() => { setDataRevision((current) => current + 1); router.refresh() }} />}
            {canManageSettings && <LayoutSettingsDialog layout={layout} onSaved={setLayout} />}
            {canManageSettings && <WorksSyncDialog stages={initialStages} onImported={() => {
              detailLoader.clear()
              setSelectedStageIds([])
              setQuery('')
              setPage(1)
              setMode('view')
              setSelectedId(null)
              setItem(null)
              setDataRevision((current) => current + 1)
              router.refresh()
            }} />}
            {canEdit && <Button onClick={startNewProduct}><Plus />신상품 등록</Button>}
          </div>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          상태를 선택하면 해당 단계 목록을, 상품명·번호·비고·주문서번호 등 내용을 검색하면 전체 상품의 결과를 표시합니다. 목록은 페이지로 나뉘며 열 제목을 눌러 정렬할 수 있습니다.
        </p>
      </section>

      {canEdit && mode === 'create' ? (
        <ProductEditor
          key={`new-${editorRevision}`}
          item={null}
          stages={initialStages}
          layout={layout}
          canEdit={canEdit}
          exchangeRate={exchangeRate}
          onSaved={reloadItem}
          onDeleted={handleDeleted}
        />
      ) : detailLoading ? (
        <div className="flex min-h-[420px] items-center justify-center rounded-xl border bg-card">
          <div className="text-center text-sm text-muted-foreground"><Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin" />상품 정보를 불러오는 중입니다.</div>
        </div>
      ) : item && selectedId ? (
        <ProductEditor
          key={`${item.id}:${item.updatedAt}`}
          item={item}
          stages={initialStages}
          layout={layout}
          canEdit={canEdit}
          exchangeRate={exchangeRate}
          onSaved={reloadItem}
          onDeleted={handleDeleted}
        />
      ) : selectedStageIds.length > 0 || hasSearchQuery ? (
        <ProductSummaryList
          key={`summary-${page}-${pageSize}-${sortBy}-${sortDirection}-${selectedStageIds.join(':')}-${query.trim()}`}
          canEdit={canEdit}
          title={selectedStageName}
          stages={initialStages}
          summaries={summaries}
          total={total}
          loading={listLoading}
          page={page}
          pageSize={pageSize}
          sortBy={sortBy}
          sortDirection={sortDirection}
          onSelect={selectProduct}
          onPrepare={prepareProduct}
          onWarmImage={detailLoader.warm}
          onDeleted={handleDeleted}
          onStageChanged={handleSummaryStageChanged}
          onPageChange={setPage}
          onPageSizeChange={(nextPageSize) => {
            setPageSize(nextPageSize)
            setPage(1)
          }}
          onSortChange={changeSummarySort}
        />
      ) : null}
    </div>
  )
}

function ProductSummaryList({
  canEdit,
  title,
  stages,
  summaries,
  total,
  loading,
  page,
  pageSize,
  sortBy,
  sortDirection,
  onSelect,
  onPrepare,
  onWarmImage,
  onDeleted,
  onStageChanged,
  onPageChange,
  onPageSizeChange,
  onSortChange,
}: {
  canEdit: boolean
  title: string
  stages: NewProductStage[]
  summaries: NewProductSummary[]
  total: number
  loading: boolean
  page: number
  pageSize: number
  sortBy: NewProductSummarySort
  sortDirection: NewProductSummarySortDirection
  onSelect: (id: string) => void
  onPrepare: (id: string) => void
  onWarmImage: (url: string) => void
  onDeleted: () => void
  onStageChanged: (itemId: string, stageId: string) => void
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
  onSortChange: (sort: NewProductSummarySort) => void
}) {
  const tableRef = useRef<HTMLTableElement>(null)
  useEffect(() => {
    if (!tableRef.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const url = (entry.target as HTMLElement).dataset.productImage
        if (url) onWarmImage(url)
        observer.unobserve(entry.target)
      }
    }, { rootMargin: '100px' })
    tableRef.current.querySelectorAll('[data-product-image]').forEach((row) => observer.observe(row))
    return () => observer.disconnect()
  }, [summaries, loading, onWarmImage])
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [changingStageIds, setChangingStageIds] = useState<string[]>([])
  const [pendingStageIds, setPendingStageIds] = useState<Record<string, string>>({})
  const [, startTransition] = useTransition()
  const visibleSelectedIds = summaries.filter((summary) => selectedIds.includes(summary.id)).map((summary) => summary.id)
  const allVisibleSelected = summaries.length > 0 && visibleSelectedIds.length === summaries.length
  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1
  const rangeEnd = Math.min(page * pageSize, total)
  const stagePositionById = new Map(stages.map((stage) => [stage.id, stage.position]))
  const stageById = new Map(stages.map((stage) => [stage.id, stage]))

  function toggle(id: string) {
    setSelectedIds((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id])
  }

  function clearPendingStage(itemId: string) {
    setPendingStageIds((current) => {
      if (!current[itemId]) return current
      const next = { ...current }
      delete next[itemId]
      return next
    })
  }

  function changeStage(summary: NewProductSummary, stageId: string) {
    if (stageId === summary.stageId || changingStageIds.includes(summary.id)) return
    const stage = stageById.get(stageId)
    if (!stage) return

    setPendingStageIds((current) => ({ ...current, [summary.id]: stageId }))
    setChangingStageIds((current) => [...new Set([...current, summary.id])])
    startTransition(async () => {
      try {
        const result = await moveNewProductsAction({ itemIds: [summary.id], stageId })
        if (!result.success) {
          clearPendingStage(summary.id)
          toast.error(result.error)
          return
        }
        onStageChanged(summary.id, stageId)
        clearPendingStage(summary.id)
        toast.success(`${summary.productName} 상태를 ${stage.name}으로 변경했습니다.`)
      } catch (error) {
        clearPendingStage(summary.id)
        toast.error(error instanceof Error ? error.message : '상태를 변경하지 못했습니다.')
      } finally {
        setChangingStageIds((current) => current.filter((itemId) => itemId !== summary.id))
      }
    })
  }

  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex flex-col gap-3 border-b px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold">{title} 상품</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            총 {total.toLocaleString('ko-KR')}건{total > 0 ? ` · ${rangeStart.toLocaleString('ko-KR')}–${rangeEnd.toLocaleString('ko-KR')}건 표시` : ''}
          </p>
        </div>
        {canEdit && !loading && summaries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={allVisibleSelected} onChange={() => setSelectedIds(allVisibleSelected ? [] : summaries.map((summary) => summary.id))} />
              현재 목록 전체 선택
            </label>
            <BulkDeleteProductsDialog
              itemIds={visibleSelectedIds}
              onDeleted={() => {
                setSelectedIds([])
                onDeleted()
              }}
            />
          </div>
        )}
      </div>
      {loading ? (
        <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" />상품 목록을 불러오는 중입니다.</div>
      ) : summaries.length > 0 ? (
        <div className="overflow-x-auto">
          <table ref={tableRef} className="w-full min-w-[940px] table-fixed text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr className="border-b">
                {canEdit && <th className="w-12 px-3 py-2.5 text-center">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={() => setSelectedIds(allVisibleSelected ? [] : summaries.map((summary) => summary.id))}
                    aria-label="현재 목록 전체 선택"
                  />
                </th>}
                <ProductSummarySortHeader label="상태" sort="status" activeSort={sortBy} direction={sortDirection} onSort={onSortChange} className="w-48 text-left" />
                <th className="w-36 px-3 py-2.5 text-center font-medium">상품번호</th>
                <ProductSummarySortHeader label="상품명" sort="productName" activeSort={sortBy} direction={sortDirection} onSort={onSortChange} className="w-[280px] text-center" />
                <ProductSummarySortHeader label="등록일" sort="createdAt" activeSort={sortBy} direction={sortDirection} onSort={onSortChange} className="w-40 text-left" />
                <ProductSummarySortHeader label="수정일" sort="updatedAt" activeSort={sortBy} direction={sortDirection} onSort={onSortChange} className="w-40 text-left" />
              </tr>
            </thead>
            <tbody>
              {summaries.map((summary, index) => {
                const stagePosition = stagePositionById.get(summary.stageId)
                const stageLabel = stagePosition != null ? `${stagePosition}. ${summary.stageName}` : summary.stageName

                return (
                  <tr
                    key={summary.id}
                    data-product-image={summary.productImageId ? `/api/new-products/attachments/${summary.productImageId}` : undefined}
                    onPointerEnter={() => onPrepare(summary.id)}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, input, label, select')) return
                      onSelect(summary.id)
                    }}
                    className={cn(
                      'cursor-pointer border-b transition-colors hover:bg-muted/50',
                      index % 2 === 1 && 'bg-muted/15',
                      selectedIds.includes(summary.id) && 'bg-violet-50 hover:bg-violet-50',
                    )}
                  >
                    {canEdit && <td className="px-3 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                      <label className="inline-flex cursor-pointer items-center justify-center" aria-label={`${summary.productName} 선택`}>
                        <input type="checkbox" checked={selectedIds.includes(summary.id)} onChange={() => toggle(summary.id)} />
                      </label>
                    </td>}
                    <td className="px-3 py-3 align-middle" onClick={(event) => event.stopPropagation()}>
                      {canEdit ? <div className="flex items-center gap-1.5">
                        <select
                          aria-label={`${summary.productName} 상태`}
                          value={pendingStageIds[summary.id] ?? summary.stageId}
                          disabled={changingStageIds.includes(summary.id)}
                          onChange={(event) => changeStage(summary, event.target.value)}
                          className={cn('h-8 min-w-0 flex-1 rounded-md border border-transparent px-2 text-xs font-medium outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-wait disabled:opacity-70', toneClasses[stageById.get(pendingStageIds[summary.id] ?? summary.stageId)?.tone ?? summary.stageTone])}
                          title={stageLabel}
                        >
                          {stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.position}. {stage.name}</option>)}
                        </select>
                        {changingStageIds.includes(summary.id) ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-label="상태 저장 중" /> : null}
                      </div> : <span className={cn("inline-block rounded-md px-2 py-1 text-xs", toneClasses[summary.stageTone])}>{stageLabel}</span>}
                    </td>
                    <td className="w-36 truncate px-3 py-3 text-center font-mono text-xs text-muted-foreground">
                      {summary.sampleCode || summary.productNumber || '미입력'}
                    </td>
                    <td className="w-[280px] px-3 py-3 align-middle">
                      <button type="button" onFocus={() => onPrepare(summary.id)} onClick={() => onSelect(summary.id)} className="block w-full text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span data-no-translate title={summary.productName} className="block truncate font-semibold text-foreground">{summary.productName}</span>
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-muted-foreground">{formatDateTime(summary.createdAt)}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-muted-foreground">{formatDateTime(summary.updatedAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex min-h-48 flex-col items-center justify-center text-center">
          <PackageSearch className="mb-2 h-8 w-8 text-muted-foreground/50" />
          <p className="text-sm font-medium">해당 상태의 상품이 없습니다.</p>
          <p className="mt-1 text-xs text-muted-foreground">검색어를 지우거나 다른 상태를 선택해주세요.</p>
        </div>
      )}
      {!loading && total > 0 && (
        <div className="border-t px-4">
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            pageSizeOptions={[25, 50, 100, 200]}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
          />
        </div>
      )}
    </section>
  )
}

function ProductSummarySortHeader({
  label,
  sort,
  activeSort,
  direction,
  onSort,
  className,
}: {
  label: string
  sort: NewProductSummarySort
  activeSort: NewProductSummarySort
  direction: NewProductSummarySortDirection
  onSort: (sort: NewProductSummarySort) => void
  className?: string
}) {
  const isActive = activeSort === sort
  return (
    <th className={cn('px-3 py-2.5 font-medium', className)} aria-sort={isActive ? direction === 'asc' ? 'ascending' : 'descending' : 'none'}>
      <button type="button" onClick={() => onSort(sort)} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={`${label} 정렬`}>
        {label}
        {isActive ? direction === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-45" />}
      </button>
    </th>
  )
}

function ToolbarField({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('block space-y-1', className)}>
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

function StageMultiSelect({ stages, selectedIds, onChange }: {
  stages: NewProductStage[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
}) {
  const filterRef = useRef<HTMLDivElement>(null)
  const [isOpen, setIsOpen] = useState(false)
  const allSelected = stages.length > 0 && selectedIds.length === stages.length
  const summary = selectedIds.length === 0
    ? '상태를 선택하세요'
    : allSelected
      ? '상태: 모두'
      : `상태: ${selectedIds.length}개 선택`

  useEffect(() => {
    if (!isOpen) return

    function closeWhenClickingOutside(event: PointerEvent) {
      if (event.target instanceof Node && !filterRef.current?.contains(event.target)) {
        setIsOpen(false)
      }
    }

    function closeWhenFocusMovesOutside(event: FocusEvent) {
      if (event.target instanceof Node && !filterRef.current?.contains(event.target)) {
        setIsOpen(false)
      }
    }

    function closeWithEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setIsOpen(false)
    }

    document.addEventListener('pointerdown', closeWhenClickingOutside)
    document.addEventListener('focusin', closeWhenFocusMovesOutside)
    document.addEventListener('keydown', closeWithEscape)
    return () => {
      document.removeEventListener('pointerdown', closeWhenClickingOutside)
      document.removeEventListener('focusin', closeWhenFocusMovesOutside)
      document.removeEventListener('keydown', closeWithEscape)
    }
  }, [isOpen])

  function toggleStage(stageId: string) {
    onChange(selectedIds.includes(stageId)
      ? selectedIds.filter((id) => id !== stageId)
      : stages.filter((stage) => selectedIds.includes(stage.id) || stage.id === stageId).map((stage) => stage.id))
  }

  return (
    <div ref={filterRef} className="relative">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-controls="new-product-stage-filter"
        onClick={() => setIsOpen((current) => !current)}
        className="flex h-8 w-full items-center justify-between rounded-lg border border-input bg-background px-2.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">{summary}</span>
        <span className={cn('ml-2 text-xs text-muted-foreground transition', isOpen && 'rotate-180')}>⌄</span>
      </button>
      {isOpen ? (
        <div id="new-product-stage-filter" className="absolute left-0 top-full z-40 mt-1 max-h-80 w-[min(90vw,360px)] overflow-y-auto rounded-lg border bg-background p-2 shadow-xl">
          <div className="flex items-center gap-2 rounded-md px-2 py-2 text-sm font-semibold hover:bg-muted/60">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => onChange(allSelected ? [] : stages.map((stage) => stage.id))}
            aria-label="전체 단계 선택"
          />
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onChange(allSelected ? [] : stages.map((stage) => stage.id))}>
              <span className="flex-1">전체 단계</span>
              <span className="text-xs font-normal text-muted-foreground">{stages.reduce((sum, stage) => sum + stage.itemCount, 0)}</span>
            </button>
          </div>
          <div className="my-1 border-t" />
          {stages.map((stage, index) => (
            <div key={stage.id} className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/60">
              <input
                type="checkbox"
                checked={selectedIds.includes(stage.id)}
                onChange={() => toggleStage(stage.id)}
                aria-label={`${index + 1}. ${stage.name} 선택`}
              />
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => toggleStage(stage.id)}>
                <span className="min-w-0 flex-1 truncate">{index + 1}. {stage.name}</span>
                <span className="text-xs text-muted-foreground">{stage.itemCount}</span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
function ProductEditor({ item, stages, layout, canEdit, exchangeRate, onSaved, onDeleted }: {
  item: NewProductItem | null
  stages: NewProductStage[]
  layout: NewProductEditorLayout
  canEdit: boolean
  exchangeRate: CnyKrwReferenceRate
  onSaved: (id: string) => void
  onDeleted: () => void
}) {
  const [values, setValues] = useState(() => item
    ? editorValues(item, exchangeRate.rate)
    : emptyEditorValues(stages[0]?.id ?? '', exchangeRate.rate))
  const [pendingAttachments, setPendingAttachments] = useState<Partial<Record<NewProductAttachment['kind'], File[]>>>({})
  const [pendingAttachmentDeletes, setPendingAttachmentDeletes] = useState<string[]>([])
  const [pending, startTransition] = useTransition()
  const [editRequested, setEditing] = useState(item === null)
  const editing = canEdit && editRequested

  function setValue<K extends keyof EditorValues>(key: K, value: EditorValues[K]) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  function setCost(value: string) {
    const calculation = calculateSalesPrices({ costKrw: normalizedNumber(value) ?? 0 })
    setValues((current) => ({
      ...current,
      estimatedCost: value,
      b2bPrice: calculation ? String(calculation.b2bPrice) : '',
      b2cPrice: calculation ? String(calculation.b2cPrice) : '',
    }))
  }

  function applyAutomaticPrice() {
    const calculation = calculateSalesPrices({
      costKrw: normalizedNumber(values.estimatedCost) ?? normalizedNumber(values.calculatedCostKrw) ?? 0,
    })
    if (!calculation) {
      toast.error('원가를 먼저 입력해주세요.')
      return
    }
    setValues((current) => ({ ...current, b2bPrice: String(calculation.b2bPrice), b2cPrice: String(calculation.b2cPrice) }))
    toast.success('펀타스틱 계산식으로 판매가를 계산했습니다.')
  }

  async function saveAttachmentChanges(itemId: string) {
    const pendingFiles = Object.entries(pendingAttachments).flatMap(([kind, files]) => (
      (files ?? []).map((file) => ({ kind: kind as NewProductAttachment['kind'], file }))
    ))
    const attachmentIdsToDelete = [...new Set(pendingAttachmentDeletes)]
    if (pendingFiles.length === 0 && attachmentIdsToDelete.length === 0) return

    const [uploadResults, deleteResults] = await Promise.all([
      Promise.allSettled(pendingFiles.map(({ kind, file }) => uploadAttachmentFile(itemId, kind, file))),
      Promise.allSettled(attachmentIdsToDelete.map((attachmentId) => deleteAttachmentFile(attachmentId))),
    ])
    const failedUploads = uploadResults.filter((result) => result.status === 'rejected').length
    const failedDeletes = deleteResults.filter((result) => result.status === 'rejected').length
    if (failedUploads > 0 || failedDeletes > 0) {
      const failedActions = [
        failedUploads > 0 ? `파일 ${failedUploads}개 업로드` : null,
        failedDeletes > 0 ? `파일 ${failedDeletes}개 삭제` : null,
      ].filter(Boolean).join(' 및 ')
      toast.warning(`상품 정보는 저장했지만 ${failedActions}에 실패했습니다.`)
    }
  }

  function save() {
    startTransition(async () => {
      if (item) {
        const result = await updateNewProductAction({ itemId: item.id, values })
        if (!result.success) {
          toast.error(result.error)
          return
        }
        await saveAttachmentChanges(item.id)
        showItemMasterSaveToast(result.itemMasterSync.status, false)
        onSaved(item.id)
        return
      }

      const result = await createNewProductAction({ values })
      if (!result.success) {
        toast.error(result.error)
        return
      }
      await saveAttachmentChanges(result.id)
      showItemMasterSaveToast(result.itemMasterSync.status, true)
      onSaved(result.id)
    })
  }

  function cancelEditing() {
    if (!item) return
    setValues(editorValues(item, exchangeRate.rate))
    setPendingAttachments({})
    setPendingAttachmentDeletes([])
    setEditing(false)
  }

  const calculation = calculateSalesPrices({
    costKrw: normalizedNumber(values.estimatedCost) ?? normalizedNumber(values.calculatedCostKrw) ?? 0,
    b2bPriceOverride: normalizedNumber(values.b2bPrice),
    b2cPriceOverride: normalizedNumber(values.b2cPrice),
  })
  const configuredSections = layout.sectionOrder.filter((section) => !layout.hiddenSections.includes(section))
  const visibleSections = item && configuredSections.includes('attachments')
    ? ['attachments' as const, ...configuredSections.filter((section) => section !== 'attachments')]
    : configuredSections
  const fieldGridClass = layout.columns === 1
    ? 'grid-cols-1'
    : layout.columns === 3
      ? 'md:grid-cols-2 2xl:grid-cols-3'
      : 'md:grid-cols-2'
  const fullWidthFieldClass = layout.columns === 1
    ? ''
    : layout.columns === 3
      ? 'md:col-span-2 2xl:col-span-3'
      : 'md:col-span-2'

  const sectionContent: Record<NewProductEditorSection, React.ReactNode> = {
    progress: (
      <EditorSection title="진행 상태" icon={Sparkles}>
        <div className={cn('grid gap-3', fieldGridClass)}>
          <Field label="현재 단계"><StageSelect value={values.stageId} onChange={(value) => setValue('stageId', value)} stages={stages} /></Field>
          <Field label="상품번호"><Input value={values.sampleCode} onChange={(event) => setValue('sampleCode', event.target.value)} placeholder="상품번호를 입력하세요" /></Field>
        </div>
      </EditorSection>
    ),
    basic: (
      <EditorSection title="기본 상품 정보" icon={PencilLine}>
        <div className={cn('grid gap-3', fieldGridClass)}>
          <Field label="상품명" required><Input value={values.productName} onChange={(event) => setValue('productName', event.target.value)} placeholder="상품명을 입력하세요" /></Field>
          <Field label="등록 상품명"><Input value={values.registeredProductName} onChange={(event) => setValue('registeredProductName', event.target.value)} /></Field>
          <Field label="제품 영문명"><Input value={values.englishName} onChange={(event) => setValue('englishName', event.target.value)} /></Field>
          <Field label="중국사용항목 (货源调查确认项目) - C"><Input value={values.chinaItemName} onChange={(event) => setValue('chinaItemName', event.target.value)} /></Field>
          <Field label="중국 구매 링크"><UrlInput value={values.sourceUrl} onChange={(value) => setValue('sourceUrl', value)} /></Field>
          <Field label="패키지 정보 URL"><UrlInput value={values.packageInfoUrl} onChange={(value) => setValue('packageInfoUrl', value)} /></Field>
          <Field label="판매예정일"><Input type="date" value={values.plannedSaleDate} onChange={(event) => setValue('plannedSaleDate', event.target.value)} /></Field>
          <Field label="상세페이지 완료예정일"><Input type="date" value={values.detailPageDueDate} onChange={(event) => setValue('detailPageDueDate', event.target.value)} /></Field>
          <Field label="B2B 판매가 (₩)"><MoneyInput value={values.b2bPrice} onChange={(value) => setValue('b2bPrice', value)} /></Field>
          <Field label="B2B 택배비"><MoneyInput value={values.b2bShippingFee} onChange={(value) => setValue('b2bShippingFee', value)} /></Field>
          <Field label="B2C 판매가 (₩)"><MoneyInput value={values.b2cPrice} onChange={(value) => setValue('b2cPrice', value)} /></Field>
          <Field label="B2C 택배비"><MoneyInput value={values.b2cShippingFee} onChange={(value) => setValue('b2cShippingFee', value)} /></Field>
          <div className={fullWidthFieldClass}>
            <OptionDetailsEditor
              value={values.optionDetails}
              disabled={Boolean(item) && !editing}
              onChange={(optionDetails) => setValue('optionDetails', optionDetails)}
            />
          </div>
          <div className={cn('space-y-5', fullWidthFieldClass)}>
            <MemoGroup title="핵심 메모">
              <MemoField editing={editing} label="필수 체크 사항" value={values.requiredChecks} onChange={(value) => setValue('requiredChecks', value)} placeholder="미팅 전 반드시 확인할 내용" />
              <MemoField editing={editing} label="비고" value={values.referenceNotes} onChange={(value) => setValue('referenceNotes', value)} />
            </MemoGroup>
            <MemoGroup title="추가 정보">
              <MemoField editing={editing} label="상품키워드" value={values.productKeywords} onChange={(value) => setValue('productKeywords', value)} placeholder="검색·등록에 사용할 상품 키워드" />
              <MemoField editing={editing} label="구매 참고사항" value={values.purchaseReferenceNotes} onChange={(value) => setValue('purchaseReferenceNotes', value)} placeholder="MOQ, 구매 옵션, 공급처 전달사항" />
            </MemoGroup>
          </div>
        </div>
      </EditorSection>
    ),
    attachments: (
      <EditorSection title="이미지 및 품질표시 파일" icon={ImageIcon}>
        <p className="mb-3 rounded-lg bg-violet-50 px-3 py-2 text-xs text-violet-800">선택하거나 삭제한 파일은 변경사항 저장을 누를 때 상품 정보와 함께 반영됩니다.</p>
        <div className={cn('grid gap-3', fieldGridClass)}>
          {attachmentKinds.map(({ kind, label }) => (
            <AttachmentPanel
              key={kind}
              kind={kind}
              label={label}
              attachments={item?.attachments ?? []}
              productName={item?.productName ?? label}
              pendingFiles={pendingAttachments[kind] ?? []}
              pendingDeleteIds={pendingAttachmentDeletes}
              disabled={pending || (Boolean(item) && !editing)}
              onPendingFilesChange={(update) => setPendingAttachments((current) => {
                const currentFiles = current[kind] ?? []
                const files = typeof update === 'function' ? update(currentFiles) : update
                return { ...current, [kind]: files }
              })}
              onPendingDeleteIdsChange={(update) => setPendingAttachmentDeletes((current) => (
                typeof update === 'function' ? update(current) : update
              ))}
            />
          ))}
        </div>
        {item?.daouWorks && <WorksAssetPanel key={item.id} itemId={item.id} />}
      </EditorSection>
    ),
    notice: (
      <EditorSection title="상품정보고시" icon={FileText}>
        <p className="mb-3 text-xs text-muted-foreground">5단계 이상 저장 시 아래 정보가 품목의 상품정보고시 입력칸에도 함께 반영됩니다.</p>
        <div className={cn('grid gap-3', fieldGridClass)}>
          <Field label="재질 (C)"><Input value={values.noticeMaterial} onChange={(event) => setValue('noticeMaterial', event.target.value)} /></Field>
          <Field label="제품 크기 (C)"><Input value={values.noticeSize} onChange={(event) => setValue('noticeSize', event.target.value)} placeholder="예: 5.5 × 5.5cm" /></Field>
          <Field label="제조사 (C)"><Input value={values.noticeManufacturer} onChange={(event) => setValue('noticeManufacturer', event.target.value)} /></Field>
          <Field label="무게 (C)"><Input value={values.noticeWeight} onChange={(event) => setValue('noticeWeight', event.target.value)} placeholder="예: 20g" /></Field>
          <Field label="제조국"><Input value={values.noticeCountry} onChange={(event) => setValue('noticeCountry', event.target.value)} /></Field>
          <Field label="용량 (C)"><Input value={values.noticeCapacity} onChange={(event) => setValue('noticeCapacity', event.target.value)} /></Field>
          <Field label="구성품"><TextArea value={values.noticeComponents} onChange={(value) => setValue('noticeComponents', value)} rows={3} resizable={false} className="h-[88px]" /></Field>
          <Field label="특이사항"><TextArea value={values.noticeSpecialNotes} onChange={(value) => setValue('noticeSpecialNotes', value)} rows={3} resizable={false} className="h-[88px]" /></Field>
        </div>
      </EditorSection>
    ),
    package: (
      <EditorSection title="패키지·등록 준비" icon={PackageSearch}>
        <div className={cn('grid gap-3', fieldGridClass)}>
          <Field label="패키지 진행완료 여부"><StatusInput value={values.packageProgressStatus} onChange={(value) => setValue('packageProgressStatus', value)} /></Field>
          <Field label="패키지 상태"><Input value={values.packageStatus} onChange={(event) => setValue('packageStatus', event.target.value)} /></Field>
          <Field label="한글 설명서 유무"><StatusInput value={values.koreanManualStatus} onChange={(value) => setValue('koreanManualStatus', value)} /></Field>
          <Field label="품질표시 작업"><Input value={values.qualityNoticeStatus} onChange={(event) => setValue('qualityNoticeStatus', event.target.value)} /></Field>
          <Field label="패키지박스 디자인"><StatusInput value={values.packageBoxDesign} onChange={(value) => setValue('packageBoxDesign', value)} /></Field>
          <Field label="패키지 제조"><StatusInput value={values.packageManufacturer} onChange={(value) => setValue('packageManufacturer', value)} /></Field>
          <Field label="패키지 포장"><StatusInput value={values.packagePacking} onChange={(value) => setValue('packagePacking', value)} /></Field>
          <Field label="택배사"><Input value={values.carrier} onChange={(event) => setValue('carrier', event.target.value)} /></Field>
        </div>
      </EditorSection>
    ),
    pricing: (
      <EditorSection title="원가 및 판매가 계산" icon={PencilLine}>
        <div className="rounded-lg border border-violet-200 bg-violet-50/50 p-3">
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-semibold text-violet-900">펀타스틱 판매가 계산식</p>
              <p className="text-xs text-violet-700">원가를 기준으로 도매·소매 판매가와 예상 마진을 계산합니다.</p>
            </div>
            <Button type="button" size="sm" onClick={applyAutomaticPrice}>자동 계산</Button>
          </div>
        </div>
        <div className={cn('mt-3 grid gap-3', fieldGridClass)}>
          <Field label="원가 (₩)"><MoneyInput value={values.estimatedCost} onChange={setCost} /></Field>
          <Field label="B2B 판매가·도매 (₩)"><MoneyInput value={values.b2bPrice} onChange={(value) => setValue('b2bPrice', value)} /></Field>
          <Field label="B2C 판매가·소매 (₩)"><MoneyInput value={values.b2cPrice} onChange={(value) => setValue('b2cPrice', value)} /></Field>
          <Field label="신고금액"><MoneyInput value={values.declaredValue} onChange={(value) => setValue('declaredValue', value)} /></Field>
        </div>
        {calculation && (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <ProfitCard label="B2B 예상" price={calculation.b2bPrice} profit={calculation.b2bProfit} margin={calculation.b2bMargin} fee="수수료 10%" />
            <ProfitCard label="B2C 예상" price={calculation.b2cPrice} profit={calculation.b2cProfit} margin={calculation.b2cMargin} fee="수수료 25%" />
          </div>
        )}
      </EditorSection>
    ),
  }

  return (
    <div className="space-y-4">
      <div className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border bg-background p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="truncate text-xl font-semibold">{item ? <span data-no-translate>{item.productName}</span> : '신상품 정보 등록'}</h2>
          <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            <CalendarDays className="h-3 w-3" />
            {item ? `최근 수정 ${formatDateTime(item.updatedAt)}` : '필요한 정보를 한 화면에서 입력한 뒤 저장하세요.'}
          </p>
        </div>
        {canEdit && <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
          {item && !editing && <DeleteProductDialog item={item} onDeleted={onDeleted} />}
          {item && !editing ? (
            <Button type="button" size="lg" onClick={() => setEditing(true)}><PencilLine />수정</Button>
          ) : (
            <>
              {item && <Button type="button" size="lg" variant="outline" onClick={cancelEditing} disabled={pending}>수정 취소</Button>}
              <Button onClick={save} disabled={pending || !values.productName.trim()} size="lg" className="w-full shrink-0 sm:w-auto"><Save />{pending ? '저장 중...' : item ? '변경사항 저장' : '신상품 저장'}</Button>
            </>
          )}
        </div>}
      </div>

      {item && <a className="text-xs underline" href={`/operations/detail-pages?workflowItem=${encodeURIComponent(item.id)}`}>이 상품의 상세페이지 제작</a>}
      {item && canEdit && <ProductLinkPanel itemId={item.id} showPurchase initialPurchaseId={item.linkedPurchaseId} disabled={editing || pending} onApplied={() => onSaved(item.id)} />}

      {visibleSections.length > 1 && (
        <nav aria-label="상품 정보 항목 바로가기" className="rounded-xl border bg-card p-3 shadow-sm">
          <p className="mb-2 text-xs font-semibold text-muted-foreground">항목 바로가기</p>
          <div className="flex flex-wrap gap-2">
            {visibleSections.map((section) => (
              <Button
                key={section}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => document.getElementById(`new-product-section-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              >
                {sectionLabels[section]}
              </Button>
            ))}
          </div>
        </nav>
      )}

      <fieldset disabled={Boolean(item) && !editing} className="space-y-4 border-0 p-0 [&_input:disabled]:!border-transparent [&_input:disabled]:!bg-transparent [&_input:disabled]:!px-0 [&_input:disabled]:!text-foreground [&_input:disabled]:!opacity-100 [&_input:disabled]:shadow-none [&_input:disabled]::placeholder:!text-transparent [&_select:disabled]:!border-transparent [&_select:disabled]:!bg-transparent [&_select:disabled]:!px-0 [&_select:disabled]:!text-foreground [&_select:disabled]:!opacity-100 [&_textarea:disabled]:!border-transparent [&_textarea:disabled]:!bg-transparent [&_textarea:disabled]:!px-0 [&_textarea:disabled]:!text-foreground [&_textarea:disabled]:!opacity-100 [&_textarea:disabled]:shadow-none">
        {visibleSections.length > 0
          ? visibleSections.map((section) => <div key={section} id={`new-product-section-${section}`} className="scroll-mt-4">{sectionContent[section]}</div>)
          : <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">표시하도록 설정된 등록 영역이 없습니다. 상단의 레이아웃 설정에서 영역을 켜주세요.</div>}
      </fieldset>

      {item?.daouWorks && <DaouWorksSourcePanel itemId={item.id} source={item.daouWorks} />}

      {item?.stageHistory && item.stageHistory.length > 0 && (
        <EditorSection title="최근 단계 변경 로그" icon={Sparkles}>
          <div className="grid gap-2 lg:grid-cols-2">
            {item.stageHistory.slice(0, 6).map((history) => (
              <div key={history.id} className="flex items-start justify-between gap-3 text-xs">
                <span className="min-w-0"><span className="text-muted-foreground">{history.fromStageName ? `${history.fromStageName} → ` : ''}</span><strong>{history.toStageName}</strong>{history.note && <span className="ml-1 text-muted-foreground">· {history.note}</span>}</span>
                <time className="shrink-0 text-muted-foreground">{shortDate(history.changedAt)}</time>
              </div>
            ))}
          </div>
        </EditorSection>
      )}

      {editing && (
        <div className="flex flex-col justify-end gap-2 rounded-xl border bg-card p-4 shadow-sm sm:flex-row">
          {item && <Button type="button" size="lg" variant="outline" onClick={cancelEditing} disabled={pending}>수정 취소</Button>}
          <Button onClick={save} disabled={pending || !values.productName.trim()} size="lg" className="w-full sm:w-auto"><Save />{pending ? '저장 중...' : item ? '변경사항 저장' : '신상품 저장'}</Button>
        </div>
      )}
    </div>
  )
}

function DaouWorksSourcePanel({ itemId, source }: {
  itemId: string
  source: NonNullable<NewProductItem['daouWorks']>
}) {
  const [rawSource, setRawSource] = useState<DaouWorksSourceData | null>(null)
  const [rawSourceLoading, setRawSourceLoading] = useState(false)
  const [rawSourceError, setRawSourceError] = useState<string | null>(null)
  const rawEntries = rawSource ? Object.entries(rawSource.rawFields) : []
  const childSections = rawSource
    ? [
      { label: '원본 옵션 행', rows: rawSource.optionRows },
      { label: '부자재 정보', rows: rawSource.materialRows },
      { label: '상품문의', rows: rawSource.inquiryRows },
    ].filter((section) => section.rows.length > 0)
    : []

  async function loadRawSource() {
    if (rawSource || rawSourceLoading) return
    setRawSourceLoading(true)
    setRawSourceError(null)
    try {
      const response = await fetch(`/api/new-products/items/${itemId}/works-source`, { cache: 'no-store' })
      const result = await response.json() as { source?: DaouWorksSourceData; error?: string }
      if (!response.ok || !result.source) throw new Error(result.error || 'WORKS 원본 정보를 불러오지 못했습니다.')
      setRawSource(result.source)
    } catch (error) {
      setRawSourceError(error instanceof Error ? error.message : 'WORKS 원본 정보를 불러오지 못했습니다.')
    } finally {
      setRawSourceLoading(false)
    }
  }

  return (
    <EditorSection title="WORKS 원본 정보" icon={FileText}>
      <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <SourceFact label="WORKS ID" value={source.sourceId} />
        <SourceFact label="원본 상태" value={source.sourceStatus} />
        <SourceFact label="등록" value={source.registeredAt ? `${formatSourceDate(source.registeredAt)}${source.registeredBy ? ` · ${source.registeredBy}` : ''}` : source.registeredBy} />
        <SourceFact label="최종 수정" value={source.updatedAt ? `${formatSourceDate(source.updatedAt)}${source.updatedBy ? ` · ${source.updatedBy}` : ''}` : source.updatedBy} />
      </div>

      <details
        className="mt-3 rounded-lg border bg-muted/20"
        onToggle={(event) => {
          if (event.currentTarget.open) void loadRawSource()
        }}
      >
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">WORKS 원본 입력값 보기</summary>
        {rawSourceLoading ? (
          <div className="flex items-center gap-2 border-t p-3 text-xs text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />원본 입력값을 불러오는 중입니다.</div>
        ) : rawSourceError ? (
          <div className="flex flex-wrap items-center gap-2 border-t p-3 text-xs text-destructive">
            <span>{rawSourceError}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void loadRawSource()}>다시 불러오기</Button>
          </div>
        ) : rawSource ? (
          <div className="space-y-4 border-t p-3">
            {rawEntries.length > 0 && (
              <div className="grid gap-x-5 gap-y-3 md:grid-cols-2">
                {rawEntries.map(([label, value]) => (
                  <div key={label} className="min-w-0 border-b border-border/60 pb-2 text-xs last:border-0">
                    <p className="text-muted-foreground">{label}</p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-foreground">{value}</p>
                  </div>
                ))}
              </div>
            )}
            {childSections.map((section) => <RawSourceRows key={section.label} label={section.label} rows={section.rows} />)}
            {rawEntries.length === 0 && childSections.length === 0 && <p className="text-xs text-muted-foreground">저장된 원본 입력값이 없습니다.</p>}
          </div>
        ) : null}
      </details>
    </EditorSection>
  )
}

function SourceFact({ label, value }: { label: string; value: string | null }) {
  return <div className="rounded-md border bg-background px-2.5 py-2"><p className="text-[10px] text-muted-foreground">{label}</p><p className="mt-0.5 break-words font-medium text-foreground">{value || '미입력'}</p></div>
}

function RawSourceRows({ label, rows }: { label: string; rows: Array<Record<string, string>> }) {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((header) => rows.some((row) => row[header]))
  return (
    <div>
      <p className="mb-2 text-xs font-semibold">{label} {rows.length}행</p>
      <div className="overflow-x-auto rounded-md border bg-background">
        <table className="min-w-full text-left text-xs">
          <thead className="bg-muted/50 text-muted-foreground"><tr>{headers.map((header) => <th key={header} className="whitespace-nowrap border-b px-2 py-1.5 font-medium">{header}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={`${label}-${index}`} className="align-top">{headers.map((header) => <td key={header} className="max-w-64 whitespace-pre-wrap break-words border-b px-2 py-1.5 last:border-b-0">{row[header] || '-'}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  )
}

function formatSourceDate(value: string) {
  return value.replace('T', ' ').replace('+09:00', '')
}

function BulkDeleteProductsDialog({ itemIds, onDeleted }: { itemIds: string[]; onDeleted: () => void }) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()

  function remove() {
    startTransition(async () => {
      const result = await deleteNewProductsAction({ itemIds })
      if (!result.success) {
        toast.error(result.error)
        return
      }
      toast.success(`신상품 ${result.deleted.toLocaleString('ko-KR')}개를 삭제했습니다.`)
      setOpen(false)
      onDeleted()
    })
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger render={(props) => <Button {...props} type="button" size="sm" variant="destructive" disabled={itemIds.length === 0}><Trash2 />선택 삭제 ({itemIds.length})</Button>} />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,480px)] -translate-x-1/2 -translate-y-1/2 rounded-xl bg-background shadow-2xl">
          <div className="p-5">
            <Dialog.Title className="text-lg font-semibold">선택한 상품을 모두 삭제할까요?</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-muted-foreground">
              선택한 <strong className="text-foreground">{itemIds.length.toLocaleString('ko-KR')}개 상품</strong>과 각 상품의 첨부파일, 단계 변경 이력이 함께 삭제됩니다. 삭제 후에는 복구할 수 없습니다.
            </Dialog.Description>
          </div>
          <div className="flex justify-end gap-2 border-t p-4">
            <Dialog.Close render={(props) => <Button {...props} type="button" variant="outline" disabled={pending}>취소</Button>} />
            <Button type="button" variant="destructive" onClick={remove} disabled={pending}>
              {pending && <Loader2 className="animate-spin" />}정말 {itemIds.length.toLocaleString('ko-KR')}개 삭제
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function DeleteProductDialog({ item, onDeleted }: { item: NewProductItem; onDeleted: () => void }) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()

  function remove() {
    startTransition(async () => {
      const result = await deleteNewProductAction({ itemId: item.id })
      if (!result.success) {
        toast.error(result.error)
        return
      }
      toast.success('신상품을 삭제했습니다.')
      setOpen(false)
      onDeleted()
    })
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger render={(props) => <Button {...props} type="button" size="lg" variant="destructive"><Trash2 />상품 삭제</Button>} />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,480px)] -translate-x-1/2 -translate-y-1/2 rounded-xl bg-background shadow-2xl">
          <div className="p-5">
            <Dialog.Title className="text-lg font-semibold">이 상품을 정말 삭제할까요?</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-muted-foreground">
              <strong data-no-translate className="text-foreground">{item.productName}</strong> 상품과 첨부파일, 단계 변경 이력이 함께 삭제됩니다. 삭제 후에는 복구할 수 없습니다.
            </Dialog.Description>
          </div>
          <div className="flex justify-end gap-2 border-t p-4">
            <Dialog.Close render={(props) => <Button {...props} type="button" variant="outline" disabled={pending}>취소</Button>} />
            <Button type="button" variant="destructive" onClick={remove} disabled={pending}>
              {pending && <Loader2 className="animate-spin" />}정말 삭제
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function EditorSection({ title, icon: Icon, children }: { title: string; icon: typeof Sparkles; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-5 shadow-sm">
      <h3 className="mb-4 flex items-center gap-2 border-b pb-3 text-base font-semibold"><Icon className="h-4 w-4 text-violet-600" />{title}</h3>
      {children}
    </section>
  )
}

function StageSettingsDialog({ stages, onSaved }: { stages: NewProductStage[]; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [drafts, setDrafts] = useState<Array<{ id?: string; name: string; tone: NewProductStageTone }>>(
    () => stages.map(({ id, name, tone }) => ({ id, name, tone })),
  )

  function setDialogOpen(next: boolean) {
    setOpen(next)
    if (next) setDrafts(stages.map(({ id, name, tone }) => ({ id, name, tone })))
  }

  function move(index: number, direction: -1 | 1) {
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= drafts.length) return
    setDrafts((current) => {
      const next = [...current]
      ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
      return next
    })
  }

  function save() {
    startTransition(async () => {
      const result = await saveNewProductStagesAction({ stages: drafts })
      if (!result.success) {
        toast.error(result.error)
        return
      }
      toast.success('진행 단계 설정을 저장했습니다.')
      setOpen(false)
      onSaved()
    })
  }

  return (
    <Dialog.Root open={open} onOpenChange={setDialogOpen}>
      <Dialog.Trigger render={(props) => <Button {...props} variant="outline"><Settings2 />단계 설정</Button>} />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[min(94vw,680px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl bg-background shadow-2xl">
          <div className="border-b p-5">
            <Dialog.Title className="text-lg font-semibold">진행 단계 설정</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">단계 이름·색상·순서를 수정하거나 새 단계를 추가합니다.</Dialog.Description>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto p-4">
            {drafts.map((stage, index) => (
              <div key={stage.id ?? `new-${index}`} className="flex items-center gap-2 rounded-lg border bg-muted/20 p-2">
                <span className="w-6 text-center text-xs font-semibold text-muted-foreground">{index + 1}</span>
                <Input value={stage.name} onChange={(event) => setDrafts((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, name: event.target.value } : entry))} className="flex-1" />
                <select value={stage.tone} onChange={(event) => setDrafts((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, tone: event.target.value as NewProductStageTone } : entry))} className={cn('h-8 rounded-lg border-0 px-2 text-xs', toneClasses[stage.tone])}>
                  {Object.keys(toneClasses).map((tone) => <option key={tone} value={tone}>{tone}</option>)}
                </select>
                <Button type="button" variant="ghost" size="icon-sm" disabled={index === 0} aria-label="위로 이동" onClick={() => move(index, -1)}><ArrowUp /></Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={index === drafts.length - 1} aria-label="아래로 이동" onClick={() => move(index, 1)}><ArrowDown /></Button>
                {!stage.id && <Button type="button" variant="ghost" size="icon-sm" aria-label="새 단계 삭제" onClick={() => setDrafts((current) => current.filter((_, entryIndex) => entryIndex !== index))}><Trash2 /></Button>}
              </div>
            ))}
            <Button type="button" variant="outline" className="w-full border-dashed" onClick={() => setDrafts((current) => [...current, { name: '새 단계', tone: 'slate' }])}><Plus />단계 추가</Button>
          </div>
          <div className="flex justify-end gap-2 border-t p-4">
            <Dialog.Close render={(props) => <Button {...props} type="button" variant="outline">취소</Button>} />
            <Button onClick={save} disabled={pending}>{pending && <Loader2 className="animate-spin" />}설정 저장</Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function LayoutSettingsDialog({ layout, onSaved }: { layout: NewProductEditorLayout; onSaved: (layout: NewProductEditorLayout) => void }) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [draft, setDraft] = useState(layout)

  function setDialogOpen(next: boolean) {
    setOpen(next)
    if (next) setDraft({ ...layout, sectionOrder: [...layout.sectionOrder], hiddenSections: [...layout.hiddenSections] })
  }

  function move(index: number, direction: -1 | 1) {
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= draft.sectionOrder.length) return
    setDraft((current) => {
      const sectionOrder = [...current.sectionOrder]
      ;[sectionOrder[index], sectionOrder[nextIndex]] = [sectionOrder[nextIndex], sectionOrder[index]]
      return { ...current, sectionOrder }
    })
  }

  function toggle(section: NewProductEditorSection) {
    setDraft((current) => ({
      ...current,
      hiddenSections: current.hiddenSections.includes(section)
        ? current.hiddenSections.filter((entry) => entry !== section)
        : [...current.hiddenSections, section],
    }))
  }

  function save() {
    startTransition(async () => {
      const result = await saveNewProductEditorLayoutAction({ layout: draft })
      if (!result.success) {
        toast.error(result.error)
        return
      }
      toast.success('등록 화면 레이아웃을 저장했습니다.')
      setOpen(false)
      onSaved(result.layout)
    })
  }

  return (
    <Dialog.Root open={open} onOpenChange={setDialogOpen}>
      <Dialog.Trigger render={(props) => <Button {...props} variant="outline"><LayoutTemplate />레이아웃 설정</Button>} />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,560px)] -translate-x-1/2 -translate-y-1/2 rounded-xl bg-background shadow-2xl">
          <div className="border-b p-5">
            <Dialog.Title className="text-lg font-semibold">상품 등록 레이아웃 설정</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">입력 영역의 순서·표시 여부·한 줄 열 수를 원하는 방식으로 저장합니다.</Dialog.Description>
          </div>
          <div className="space-y-5 p-5">
            <Field label="한 줄 입력 열 수">
              <select value={draft.columns} onChange={(event) => setDraft((current) => ({ ...current, columns: Number(event.target.value) as 1 | 2 | 3 }))} className="h-8 w-full rounded-lg border bg-background px-2 text-sm">
                <option value={1}>1열 · 넓게 입력</option>
                <option value={2}>2열 · 기본</option>
                <option value={3}>3열 · 많은 항목 보기</option>
              </select>
            </Field>
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground">영역 순서와 표시 여부</p>
              <div className="space-y-2">
                {draft.sectionOrder.map((section, index) => {
                  const visible = !draft.hiddenSections.includes(section)
                  const required = section === 'basic'
                  return (
                    <div key={section} className="flex items-center gap-2 rounded-lg border p-2">
                      <input type="checkbox" checked={visible} disabled={required} onChange={() => toggle(section)} aria-label={`${sectionLabels[section]} 표시`} />
                      <span className={cn('flex-1 text-sm font-medium', !visible && 'text-muted-foreground line-through')}>{sectionLabels[section]}{required && <span className="ml-1 text-[10px] text-violet-600">필수</span>}</span>
                      <Button type="button" variant="ghost" size="icon-sm" disabled={index === 0} aria-label="위로 이동" onClick={() => move(index, -1)}><ArrowUp /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" disabled={index === draft.sectionOrder.length - 1} aria-label="아래로 이동" onClick={() => move(index, 1)}><ArrowDown /></Button>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t p-4">
            <Dialog.Close render={(props) => <Button {...props} type="button" variant="outline">취소</Button>} />
            <Button onClick={save} disabled={pending}>{pending && <Loader2 className="animate-spin" />}레이아웃 저장</Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Field({ label, required, className, children }: { label: string; required?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <label className={cn('block space-y-1.5', className)}>
      <span className="flex min-h-8 items-end text-xs font-medium leading-4 text-foreground">{label}{required && <span className="ml-1 text-red-500">*</span>}</span>
      {children}
    </label>
  )
}

function MemoGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-sm font-semibold text-foreground">{title}</p>
      <div className="grid gap-3 md:grid-cols-2">{children}</div>
    </div>
  )
}

function MemoField({ editing, label, value, onChange, placeholder }: {
  editing: boolean
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <Field label={label}>
      {editing
        ? <TextArea value={value} onChange={onChange} placeholder={placeholder} rows={3} resizable={false} className="h-[88px]" />
        : <p className={cn('min-h-6 whitespace-pre-wrap break-words py-1 text-sm text-foreground', !value.trim() && 'text-muted-foreground')}>{value.trim() || '등록된 내용 없음'}</p>}
    </Field>
  )
}

function StageSelect({ value, onChange, stages }: { value: string; onChange: (value: string) => void; stages: NewProductStage[] }) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value)} className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30">
      {stages.map((stage, index) => <option key={stage.id} value={stage.id}>{index + 1}. {stage.name}</option>)}
    </select>
  )
}

function StatusInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value)} className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm">
      <option value="">선택 안 함</option>
      <option value="대기">대기</option>
      <option value="진행중">진행중</option>
      <option value="완료">완료</option>
      <option value="해당없음">해당없음</option>
    </select>
  )
}

function UrlInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="flex gap-1">
      <Input type="url" value={value} onChange={(event) => onChange(event.target.value)} placeholder="https://" />
      {/^https?:\/\//.test(value) && (
        <a href={value} target="_blank" rel="noreferrer" aria-label="링크 열기" title="링크 열기" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-background text-foreground hover:bg-muted">
          <ExternalLink className="h-4 w-4" />
        </a>
      )}
    </div>
  )
}

function TextArea({ value, onChange, placeholder, rows = 3, resizable = true, className }: { value: string; onChange: (value: string) => void; placeholder?: string; rows?: number; resizable?: boolean; className?: string }) {
  return <textarea value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} rows={rows} className={cn('w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/30', resizable ? 'resize-y' : 'resize-none', rows === 1 && 'h-8 resize-none py-1', className)} />
}

function MoneyInput({ value, onChange, unit = '원' }: { value: string; onChange: (value: string) => void; unit?: string }) {
  const [focused, setFocused] = useState(false)
  const normalizedValue = normalizeMoneyInput(value)
  const displayValue = focused ? normalizedValue : formatMoneyInput(normalizedValue, unit)

  return (
    <Input
      inputMode="decimal"
      value={displayValue}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(event) => onChange(normalizeMoneyInput(event.target.value))}
      placeholder={`0${unit}`}
    />
  )
}

function normalizeMoneyInput(value: string) {
  const cleaned = value.replace(/[^0-9.]/g, '')
  const [integerPart = '', ...decimalParts] = cleaned.split('.')
  if (decimalParts.length === 0) return integerPart
  return `${integerPart}.${decimalParts.join('')}`
}

function formatMoneyInput(value: string, unit: string) {
  const formatted = formatNumericInput(value)
  return formatted ? `${formatted}${unit}` : ''
}

function formatNumericInput(value: string) {
  if (!value) return ''
  const [integerPart = '', decimalPart] = value.split('.')
  const formattedInteger = Number(integerPart || 0).toLocaleString('ko-KR')
  return decimalPart == null ? formattedInteger : `${formattedInteger}.${decimalPart}`
}

function ProfitCard({ label, price, profit, margin, fee }: { label: string; price: number; profit: number; margin: number; fee: string }) {
  return (
    <div className="rounded-lg border bg-muted/25 p-3">
      <div className="flex items-center justify-between"><strong className="text-xs">{label}</strong><span className="text-[10px] text-muted-foreground">{fee}</span></div>
      <p className="mt-2 text-lg font-bold">{won(price)}</p>
      <p className={cn('text-xs', profit >= 0 ? 'text-emerald-700' : 'text-red-600')}>예상 이익 {won(profit)} · 마진 {(margin * 100).toFixed(1)}%</p>
    </div>
  )
}

function OptionDetailsEditor({ value, onChange, disabled }: {
  value: EditorOptionDetail[]
  onChange: (value: EditorOptionDetail[]) => void
  disabled: boolean
}) {
  function updateOption(index: number, key: keyof EditorOptionDetail, nextValue: string) {
    onChange(value.map((option, optionIndex) => (
      optionIndex === index ? { ...option, [key]: nextValue } : option
    )))
  }

  function addOption() {
    onChange([...value, emptyOptionDetail()])
  }

  function removeOption(index: number) {
    onChange(value.filter((_, optionIndex) => optionIndex !== index))
  }

  return (
    <section className="overflow-hidden rounded-lg border bg-card">
      <div className="flex flex-col gap-2 border-b px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h4 className="text-sm font-semibold">옵션별 등록 정보</h4>
          <p className="mt-0.5 text-[11px] text-muted-foreground">옵션별 정보를 한 표에서 관리합니다. 제품 낱개 사이즈와 벌크 사이즈는 제외했습니다.</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={addOption} disabled={disabled}>
          <Plus />옵션 추가
        </Button>
      </div>
      <div className="w-full">
        <table className="w-full table-fixed text-left text-[11px]">
          <colgroup>
            <col className="w-[11%]" />
            <col className="w-[11%]" />
            <col className="w-[6%]" />
            <col className="w-[7%]" />
            <col className="w-[7%]" />
            <col className="w-[14%]" />
            <col className="w-[8%]" />
            <col className="w-[8%]" />
            <col className="w-[6%]" />
            <col className="w-[8%]" />
            <col className="w-[8%]" />
            <col className="w-[6%]" />
          </colgroup>
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <OptionTableHeader>옵션명</OptionTableHeader>
              <OptionTableHeader>사방넷코드</OptionTableHeader>
              <OptionTableHeader>등록</OptionTableHeader>
              <OptionTableHeader>원가 (元)</OptionTableHeader>
              <OptionTableHeader>운송비</OptionTableHeader>
              <OptionTableHeader>구매참고사항</OptionTableHeader>
              <OptionTableHeader>원가 (₩)</OptionTableHeader>
              <OptionTableHeader>이전원가</OptionTableHeader>
              <OptionTableHeader>환율</OptionTableHeader>
              <OptionTableHeader>B2B 추가금</OptionTableHeader>
              <OptionTableHeader>B2C 추가금</OptionTableHeader>
              <OptionTableHeader>삭제</OptionTableHeader>
            </tr>
          </thead>
          <tbody>
            {value.map((option, index) => (
              <tr key={option.id} className="border-t align-top">
                <OptionTableCell><OptionTableInput value={option.optionName} onChange={(nextValue) => updateOption(index, 'optionName', nextValue)} disabled={disabled} /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.sabangnetOptionCode} onChange={(nextValue) => updateOption(index, 'sabangnetOptionCode', nextValue)} disabled={disabled} /></OptionTableCell>
                <OptionTableCell>
                  <OptionRegistrationInput value={option.sabangnetRegistered} onChange={(nextValue) => updateOption(index, 'sabangnetRegistered', nextValue)} disabled={disabled} />
                </OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.chinaUnitPriceCny} onChange={(nextValue) => updateOption(index, 'chinaUnitPriceCny', nextValue)} disabled={disabled} inputMode="decimal" numeric /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.unitShippingCny} onChange={(nextValue) => updateOption(index, 'unitShippingCny', nextValue)} disabled={disabled} inputMode="decimal" numeric /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.purchaseReferenceNotes} onChange={(nextValue) => updateOption(index, 'purchaseReferenceNotes', nextValue)} disabled={disabled} /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.costKrw} onChange={(nextValue) => updateOption(index, 'costKrw', nextValue)} disabled={disabled} inputMode="numeric" numeric /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.previousCostKrw} onChange={(nextValue) => updateOption(index, 'previousCostKrw', nextValue)} disabled={disabled} inputMode="numeric" numeric /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.exchangeRateKrw} onChange={(nextValue) => updateOption(index, 'exchangeRateKrw', nextValue)} disabled={disabled} inputMode="decimal" numeric /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.b2bPrice} onChange={(nextValue) => updateOption(index, 'b2bPrice', nextValue)} disabled={disabled} inputMode="numeric" numeric /></OptionTableCell>
                <OptionTableCell><OptionTableInput value={option.b2cPrice} onChange={(nextValue) => updateOption(index, 'b2cPrice', nextValue)} disabled={disabled} inputMode="numeric" numeric /></OptionTableCell>
                <OptionTableCell className="text-center">
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`${index + 1}번 옵션 삭제`} onClick={() => removeOption(index)} disabled={disabled}><Trash2 /></Button>
                </OptionTableCell>
              </tr>
            ))}
            {value.length === 0 && (
              <tr className="border-t">
                <td colSpan={12} className="px-3 py-7 text-center text-sm text-muted-foreground">등록할 옵션이 없습니다. 옵션 추가를 눌러 입력하세요.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function OptionTableHeader({ children }: { children: React.ReactNode }) {
  return <th className="border-r px-1.5 py-2 text-center text-[10px] font-medium leading-3 last:border-r-0">{children}</th>
}

function OptionTableCell({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={cn('border-r p-1 last:border-r-0', className)}>{children}</td>
}

function OptionRegistrationInput({ value, onChange, disabled }: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const displayValue = value === 'Y' ? '등록' : value === 'N' ? '미등록' : value
  return <Input value={displayValue} onChange={(event) => onChange(event.target.value)} disabled={disabled} placeholder="등록/미등록" className="h-8 w-full min-w-0 px-1 text-center text-[10px]" />
}

function OptionTableInput({ value, onChange, disabled, inputMode, numeric = false }: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
  inputMode?: 'decimal' | 'numeric'
  numeric?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const normalizedValue = numeric ? normalizeMoneyInput(value) : value
  const displayValue = numeric && !focused ? formatNumericInput(normalizedValue) : normalizedValue
  return <Input value={displayValue} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onChange={(event) => onChange(numeric ? normalizeMoneyInput(event.target.value) : event.target.value)} disabled={disabled} inputMode={inputMode} className="h-8 w-full min-w-0 px-1 text-center text-[11px]" />
}

function AttachmentPanel({ kind, label, productName, attachments, pendingFiles, pendingDeleteIds, onPendingFilesChange, onPendingDeleteIdsChange, disabled }: {
  kind: NewProductAttachment['kind']
  label: string
  productName: string
  attachments: NewProductAttachment[]
  pendingFiles: File[]
  pendingDeleteIds: string[]
  onPendingFilesChange: (update: React.SetStateAction<File[]>) => void
  onPendingDeleteIdsChange: (update: React.SetStateAction<string[]>) => void
  disabled: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [selectedAttachmentIds, setSelectedAttachmentIds] = useState<string[]>([])
  const savedFiles = attachments.filter((attachment) => attachment.kind === kind)
  const files = savedFiles.filter((attachment) => !pendingDeleteIds.includes(attachment.id))
  const deletedFiles = savedFiles.filter((attachment) => pendingDeleteIds.includes(attachment.id))
  const isPdf = kind === 'quality_pdf'
  const selectedAttachments = files.filter((attachment) => selectedAttachmentIds.includes(attachment.id))
  const allAttachmentsSelected = files.length > 0 && selectedAttachments.length === files.length
  const busy = uploading

  async function queueFiles(selectedFiles?: FileList | File[] | null) {
    const filesToUpload = selectedFiles ? Array.from(selectedFiles) : []
    if (filesToUpload.length === 0) return

    setUploading(true)
    const validFiles: File[] = []
    const invalidFiles: string[] = []
    let optimizedImageCount = 0
    try {
      for (const file of filesToUpload) {
        try {
          const preparedFile = await prepareAttachmentFile(file, isPdf)
          validFiles.push(preparedFile.file)
          if (preparedFile.optimized) optimizedImageCount += 1
        } catch (error) {
          invalidFiles.push(error instanceof Error ? error.message : '파일을 준비하지 못했습니다.')
        }
      }
      if (invalidFiles.length > 0) {
        toast.error(`${invalidFiles.length}개 파일을 제외했습니다. ${invalidFiles[0]}`)
      }
      if (validFiles.length === 0) return

      const optimizationLabel = optimizedImageCount > 0 ? ` · 이미지 ${optimizedImageCount}개 용량 자동 최적화` : ''
      onPendingFilesChange((currentFiles) => [...currentFiles, ...validFiles])
      toast.success(`${validFiles.length}개 파일을 저장 대기 목록에 추가했습니다.${optimizationLabel}`)
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  function toggleAttachment(id: string) {
    setSelectedAttachmentIds((current) => current.includes(id)
      ? current.filter((attachmentId) => attachmentId !== id)
      : [...current, id])
  }

  function toggleAllAttachments() {
    setSelectedAttachmentIds(allAttachmentsSelected ? [] : files.map((attachment) => attachment.id))
  }

  function queueRemoval(attachmentsToRemove: NewProductAttachment[]) {
    if (busy || disabled || attachmentsToRemove.length === 0) return
    const label = attachmentsToRemove.length === 1
      ? `“${attachmentsToRemove[0]!.fileName}” 파일을 삭제 대기할까요?`
      : `선택한 ${attachmentsToRemove.length}개 파일을 삭제 대기할까요?`
    if (!window.confirm(`${label} 변경사항 저장을 눌러야 실제로 삭제됩니다.`)) return

    const ids = new Set(attachmentsToRemove.map((attachment) => attachment.id))
    onPendingDeleteIdsChange((current) => [...new Set([...current, ...ids])])
    setSelectedAttachmentIds((current) => current.filter((id) => !ids.has(id)))
    toast.success(attachmentsToRemove.length === 1 ? '파일을 삭제 대기 목록에 넣었습니다.' : `${attachmentsToRemove.length}개 파일을 삭제 대기 목록에 넣었습니다.`)
  }

  function restore(attachmentId: string) {
    onPendingDeleteIdsChange((current) => current.filter((id) => id !== attachmentId))
  }

  return (
    <div className="rounded-lg border p-3">
      <p className="mb-2 text-xs font-semibold">{label}</p>
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => { if (!disabled) event.preventDefault() }}
        onDrop={(event) => { event.preventDefault(); if (!busy && !disabled) void queueFiles(event.dataTransfer.files) }}
        className="flex w-full flex-col items-center justify-center rounded-lg border border-dashed py-4 text-xs text-muted-foreground transition hover:border-violet-400 hover:bg-violet-50/50 disabled:cursor-not-allowed"
      >
        {busy ? <Loader2 className="mb-1 h-5 w-5 animate-spin" /> : <UploadCloud className="mb-1 h-5 w-5" />}
        {uploading ? '파일 준비 중...' : isPdf ? 'PDF를 끌어놓거나 클릭' : '이미지를 여러 장 끌어놓거나 클릭'}
      </button>
      <input ref={inputRef} type="file" accept={isPdf ? 'application/pdf' : 'image/jpeg,image/png,image/webp,image/gif'} multiple={!isPdf} disabled={busy || disabled} className="hidden" onChange={(event) => void queueFiles(event.target.files)} />
      {files.length > 0 && (
        <div className="mt-2 space-y-2">
          {files.length > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1.5 text-xs">
              <label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
                <input type="checkbox" checked={allAttachmentsSelected} onChange={toggleAllAttachments} disabled={busy || disabled} className="size-3.5 accent-foreground" />
                전체 선택
              </label>
              <Button type="button" size="sm" variant="destructive" onClick={() => queueRemoval(selectedAttachments)} disabled={busy || disabled || selectedAttachments.length === 0} className="h-7 px-2 text-xs">
                <Trash2 className="h-3.5 w-3.5" />
                선택 삭제 ({selectedAttachments.length})
              </Button>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
            {files.map((attachment) => (
              <div key={attachment.id} className={cn('group relative overflow-hidden rounded-md border bg-muted/20', selectedAttachmentIds.includes(attachment.id) && 'border-violet-500 ring-1 ring-violet-200')}>
                {files.length > 1 ? (
                  <label className="absolute left-1 top-1 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-background/90 shadow-sm" title="삭제할 파일 선택">
                    <input type="checkbox" checked={selectedAttachmentIds.includes(attachment.id)} onChange={() => toggleAttachment(attachment.id)} disabled={busy || disabled} aria-label={`${attachment.fileName} 선택`} className="size-3.5 accent-foreground" />
                  </label>
                ) : null}
                {isPdf ? <a href={`/api/new-products/attachments/${attachment.id}`} target="_blank" rel="noreferrer" className="block">
                    <div className="flex h-20 flex-col items-center justify-center px-2"><FileText className="h-6 w-6 text-red-500" /><span className="mt-1 line-clamp-1 max-w-full text-[10px]">{attachment.fileName}</span></div>
                  </a> : <ProductImageGalleryButton productName={productName} imageUrls={[
                    `/api/new-products/attachments/${attachment.id}`,
                    ...files.filter((file) => file.id !== attachment.id).map((file) => `/api/new-products/attachments/${file.id}`),
                  ]} className="block w-full">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/new-products/attachments/${attachment.id}`} alt={attachment.fileName} loading={files[0]?.id === attachment.id ? 'eager' : 'lazy'} fetchPriority={files[0]?.id === attachment.id ? 'high' : 'auto'} decoding="async" className="h-24 w-full object-cover" />
                  </ProductImageGalleryButton>}
                <button type="button" aria-label="첨부 삭제" disabled={busy || disabled} onClick={() => queueRemoval([attachment])} className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition group-hover:opacity-100 disabled:cursor-not-allowed"><Trash2 className="h-3 w-3" /></button>
              </div>
            ))}
          </div>
        </div>
      )}
      {pendingFiles.length > 0 && (
        <div className="mt-2 space-y-1">
          {pendingFiles.map((file, index) => (
            <div key={`${file.name}-${file.lastModified}-${index}`} className="flex items-center gap-2 rounded-md bg-violet-50 px-2 py-1.5 text-xs text-violet-800">
              {isPdf ? <FileText className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <button type="button" aria-label="대기 파일 제거" disabled={busy || disabled} onClick={() => onPendingFilesChange((currentFiles) => currentFiles.filter((_, fileIndex) => fileIndex !== index))}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
        </div>
      )}
      {deletedFiles.length > 0 && (
        <div className="mt-2 space-y-1 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
          <p className="font-medium">저장 시 삭제 ({deletedFiles.length})</p>
          {deletedFiles.map((attachment) => (
            <div key={attachment.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
              <button type="button" disabled={busy || disabled} onClick={() => restore(attachment.id)} className="shrink-0 underline underline-offset-2">되돌리기</button>
            </div>
          ))}
        </div>
      )}
      <p className="mt-2 text-[10px] text-muted-foreground">저장 파일당 최대 4MB{!isPdf && ' · 원본 25MB까지 자동 최적화 · 여러 장 선택 가능'}</p>
    </div>
  )
}

const attachmentKinds: Array<{ kind: NewProductAttachment['kind']; label: string }> = [
  { kind: 'product_image', label: '제품 이미지' },
  { kind: 'sample_china_image', label: '샘플 입고 구성품·검수 이미지 (중국)' },
  { kind: 'final_sample_image', label: '샘플 확정 이미지·구성품 (한국)' },
  { kind: 'quality_pdf', label: '품질표시 등록 PDF' },
]

function showItemMasterSaveToast(
  status: 'not_required' | 'pending_code' | 'created' | 'updated',
  created: boolean,
) {
  if (status === 'pending_code') {
    toast.warning('신상품은 저장했습니다. 사방넷코드 입력 후 상품 업무 연계에서 동기화해주세요.')
    return
  }
  if (status === 'created') {
    toast.success('신상품 정보를 저장하고 품목에 새로 추가했습니다.')
    return
  }
  if (status === 'updated') {
    toast.success('신상품 정보와 기존 품목 정보를 함께 갱신했습니다.')
    return
  }
  toast.success(created ? '신상품을 등록했습니다.' : '신상품 정보를 저장했습니다.')
}

async function uploadAttachmentFile(itemId: string, kind: NewProductAttachment['kind'], file: File) {
  const formData = new FormData()
  formData.set('itemId', itemId)
  formData.set('kind', kind)
  formData.set('file', file)
  const response = await fetch('/api/new-products/attachments', { method: 'POST', body: formData })
  const result = await response.json() as { success?: boolean; error?: string }
  if (!response.ok) throw new Error(result.error || '업로드에 실패했습니다.')
}

async function deleteAttachmentFile(attachmentId: string) {
  const response = await fetch(`/api/new-products/attachments/${attachmentId}`, { method: 'DELETE' })
  const result = await response.json() as { success?: boolean; error?: string }
  if (!response.ok) throw new Error(result.error || '파일 삭제에 실패했습니다.')
}

const maxAttachmentFileSize = 4 * 1024 * 1024
const maxSourceImageFileSize = 25 * 1024 * 1024
const targetImageFileSize = 3.5 * 1024 * 1024
const maxImageSide = 2400
const minImageSide = 960
const imageMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

type PreparedAttachmentFile = {
  file: File
  optimized: boolean
}

async function prepareAttachmentFile(file: File, isPdf: boolean): Promise<PreparedAttachmentFile> {
  const typeError = attachmentTypeValidationError(file, isPdf)
  if (typeError) throw new Error(typeError)
  if (file.size <= 0) throw new Error('빈 파일은 업로드할 수 없습니다.')
  if (isPdf || file.type === 'image/gif') {
    const validationError = attachmentValidationError(file, isPdf)
    if (validationError) throw new Error(validationError)
    return { file, optimized: false }
  }
  if (file.size > maxSourceImageFileSize) {
    throw new Error('이미지 원본은 25MB 이하만 자동 최적화할 수 있습니다.')
  }

  try {
    const preparedFile = await optimizeImageAttachment(file)
    const validationError = attachmentValidationError(preparedFile.file, false)
    if (validationError) throw new Error(validationError)
    return preparedFile
  } catch (error) {
    if (file.size <= maxAttachmentFileSize) return { file, optimized: false }
    throw error
  }
}

async function optimizeImageAttachment(file: File): Promise<PreparedAttachmentFile> {
  const bitmap = await createImageBitmap(file)
  try {
    if (file.size <= targetImageFileSize && bitmap.width <= maxImageSide && bitmap.height <= maxImageSide) {
      return { file, optimized: false }
    }

    const ratio = Math.min(maxImageSide / bitmap.width, maxImageSide / bitmap.height, 1)
    let width = Math.max(Math.round(bitmap.width * ratio), 1)
    let height = Math.max(Math.round(bitmap.height * ratio), 1)
    let smallestFile = file
    for (let resizeAttempt = 0; resizeAttempt < 4; resizeAttempt += 1) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('이미지 최적화를 시작하지 못했습니다.')
      context.drawImage(bitmap, 0, 0, width, height)

      for (const quality of [0.86, 0.78, 0.7]) {
        const blob = await canvasToBlob(canvas, quality)
        const compressedFile = fileFromImageBlob(file, blob)
        if (compressedFile.size < smallestFile.size) smallestFile = compressedFile
        if (compressedFile.size <= targetImageFileSize) {
          return { file: smallestFile, optimized: smallestFile !== file }
        }
      }

      if (Math.max(width, height) <= minImageSide) break
      width = Math.max(Math.round(width * 0.8), 1)
      height = Math.max(Math.round(height * 0.8), 1)
    }
    return { file: smallestFile, optimized: smallestFile !== file }
  } finally {
    bitmap.close()
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('이미지 최적화에 실패했습니다.'))
    }, 'image/webp', quality)
  })
}

function fileFromImageBlob(file: File, blob: Blob) {
  const type = blob.type || 'image/webp'
  const extension = type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : 'webp'
  const baseName = file.name.replace(/\.[^.]+$/, '') || `image-${Date.now()}`
  return new File([blob], `${baseName}.${extension}`, { type, lastModified: file.lastModified })
}

function attachmentValidationError(file: File, isPdf: boolean) {
  if (file.size <= 0 || file.size > maxAttachmentFileSize) return '파일은 4MB 이하만 업로드할 수 있습니다.'
  return attachmentTypeValidationError(file, isPdf)
}

function attachmentTypeValidationError(file: File, isPdf: boolean) {
  if (isPdf && file.type !== 'application/pdf') return '품질표시 파일은 PDF만 가능합니다.'
  if (!isPdf && !imageMimeTypes.has(file.type)) return '이미지는 JPG, PNG, WEBP, GIF만 가능합니다.'
  return null
}

type EditorOptionDetail = {
  id: string
  optionName: string
  sabangnetOptionCode: string
  sabangnetRegistered: string
  chinaUnitPriceCny: string
  unitShippingCny: string
  purchaseReferenceNotes: string
  costKrw: string
  previousCostKrw: string
  exchangeRateKrw: string
  b2bPrice: string
  b2cPrice: string
}

type EditorValues = ReturnType<typeof emptyEditorValues>

function emptyOptionDetail(): EditorOptionDetail {
  return {
    id: `option-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    optionName: '',
    sabangnetOptionCode: '',
    sabangnetRegistered: '',
    chinaUnitPriceCny: '',
    unitShippingCny: '',
    purchaseReferenceNotes: '',
    costKrw: '',
    previousCostKrw: '',
    exchangeRateKrw: '',
    b2bPrice: '',
    b2cPrice: '',
  }
}

function editorOptionDetail(option: NewProductOptionDetail): EditorOptionDetail {
  return {
    id: option.id,
    optionName: option.optionName ?? '',
    sabangnetOptionCode: option.sabangnetOptionCode ?? '',
    sabangnetRegistered: option.sabangnetRegistered ?? '',
    chinaUnitPriceCny: valueString(option.chinaUnitPriceCny),
    unitShippingCny: valueString(option.unitShippingCny),
    purchaseReferenceNotes: option.purchaseReferenceNotes ?? '',
    costKrw: valueString(option.costKrw),
    previousCostKrw: valueString(option.previousCostKrw),
    exchangeRateKrw: valueString(option.exchangeRateKrw),
    b2bPrice: valueString(option.b2bPrice),
    b2cPrice: valueString(option.b2cPrice),
  }
}

function emptyEditorValues(stageId: string, exchangeRateKrw: number) {
  return {
    stageId,
    sampleCode: '',
    productName: '',
    productOption: '',
    optionDetails: [] as EditorOptionDetail[],
    chinaUnitPriceCny: '',
    unitShippingCny: '',
    exchangeRateKrw: String(exchangeRateKrw),
    calculatedCostKrw: '',
    domesticSaleUrl: '',
    domesticSalePrice: '',
    detailPageUrl: '',
    memo1: '',
    memo2: '',
    englishName: '',
    sourceUrl: '',
    requiredChecks: '',
    estimatedCost: '',
    historyNotes: '',
    referenceNotes: '',
    chinaItemName: '',
    plannedSaleDate: '',
    detailPageDueDate: '',
    registeredProductName: '',
    packageInfoUrl: '',
    packageProgressStatus: '',
    packageStatus: '',
    koreanManualStatus: '',
    declaredValue: '',
    b2bPrice: '',
    b2cPrice: '',
    carrier: '',
    b2bShippingFee: '',
    b2cShippingFee: '',
    qualityNoticeStatus: '',
    packageBoxDesign: '',
    packageManufacturer: '',
    packagePacking: '',
    sabangnetCode: '',
    productKeywords: '',
    purchaseReferenceNotes: '',
    previousCostKrw: '',
    b2bOptionSurcharge: '',
    b2cOptionSurcharge: '',
    noticeMaterial: '',
    noticeSize: '',
    noticeManufacturer: '',
    noticeWeight: '',
    noticeCountry: '',
    noticeCapacity: '',
    noticeFoodSafety: '',
    noticeComponents: '',
    noticeSpecialNotes: '',
  }
}

function editorValues(item: NewProductItem, defaultExchangeRate: number): EditorValues {
  return {
    stageId: item.stageId,
    sampleCode: item.sampleCode ?? '',
    productName: item.productName,
    productOption: item.productOption ?? '',
    optionDetails: item.optionDetails.map(editorOptionDetail),
    chinaUnitPriceCny: valueString(item.chinaUnitPriceCny),
    unitShippingCny: valueString(item.unitShippingCny),
    exchangeRateKrw: valueString(item.exchangeRateKrw ?? defaultExchangeRate),
    calculatedCostKrw: valueString(item.calculatedCostKrw),
    domesticSaleUrl: item.domesticSaleUrl ?? '',
    domesticSalePrice: valueString(item.domesticSalePrice),
    detailPageUrl: item.detailPageUrl ?? '',
    memo1: item.memo1 ?? '',
    memo2: item.memo2 ?? '',
    englishName: item.englishName ?? '',
    sourceUrl: item.sourceUrl ?? '',
    requiredChecks: item.requiredChecks ?? '',
    estimatedCost: valueString(item.estimatedCost),
    historyNotes: item.historyNotes ?? '',
    referenceNotes: item.referenceNotes ?? '',
    chinaItemName: item.chinaItemName ?? '',
    plannedSaleDate: item.plannedSaleDate ?? '',
    detailPageDueDate: item.detailPageDueDate ?? '',
    registeredProductName: item.registeredProductName ?? '',
    packageInfoUrl: item.packageInfoUrl ?? '',
    packageProgressStatus: item.packageProgressStatus ?? '',
    packageStatus: item.packageStatus ?? '',
    koreanManualStatus: item.koreanManualStatus ?? '',
    declaredValue: valueString(item.declaredValue),
    b2bPrice: valueString(item.b2bPrice),
    b2cPrice: valueString(item.b2cPrice),
    carrier: item.carrier ?? '',
    b2bShippingFee: valueString(item.b2bShippingFee),
    b2cShippingFee: valueString(item.b2cShippingFee),
    qualityNoticeStatus: item.qualityNoticeStatus ?? '',
    packageBoxDesign: item.packageBoxDesign ?? '',
    packageManufacturer: item.packageManufacturer ?? '',
    packagePacking: item.packagePacking ?? '',
    sabangnetCode: item.sabangnetCode ?? '',
    productKeywords: item.productKeywords ?? '',
    purchaseReferenceNotes: item.purchaseReferenceNotes ?? '',
    previousCostKrw: valueString(item.previousCostKrw),
    b2bOptionSurcharge: valueString(item.b2bOptionSurcharge),
    b2cOptionSurcharge: valueString(item.b2cOptionSurcharge),
    noticeMaterial: item.noticeMaterial ?? '',
    noticeSize: item.noticeSize ?? '',
    noticeManufacturer: item.noticeManufacturer ?? '',
    noticeWeight: item.noticeWeight ?? '',
    noticeCountry: item.noticeCountry ?? '',
    noticeCapacity: item.noticeCapacity ?? '',
    noticeFoodSafety: item.noticeFoodSafety ?? '',
    noticeComponents: item.noticeComponents ?? '',
    noticeSpecialNotes: item.noticeSpecialNotes ?? '',
  }
}

function normalizedNumber(value: string) {
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function valueString(value: number | null) {
  return value == null ? '' : String(value)
}

function won(value: number) {
  return `${Math.round(value).toLocaleString('ko-KR')}원`
}

function shortDate(value: string | null) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('ko-KR', { month: '2-digit', day: '2-digit' }).format(date)
}

function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
}
