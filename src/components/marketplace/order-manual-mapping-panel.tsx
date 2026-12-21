'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Layers, RefreshCw, Search, ShieldAlert, X } from 'lucide-react'
import type {
  ManualMappingCheckResult,
  ManualMappingConflict,
  ManualMappingMatchMode,
  ManualMappingRematchSummary,
  ManualMappingSaveResult,
  UnmappedOrderItemView,
  UnmappedOrderListResult,
} from '@/lib/orders/manual-mapping'

interface ProductSearchResult {
  id: string
  internalSku: string
  name: string
  warehouseLocation: string | null
  basePrice: string | null
  costPrice: string | null
  optionName: string | null
  optionHint: string | null
  availableStock: number | null
}

interface ComponentDraft {
  sku: string
  quantity: number
  productName: string
  optionName: string | null
}

const CONFLICT_CODE_LABELS: Record<ManualMappingConflict['code'], string> = {
  blocked_source_key: '차단된 매핑키',
  invalid_component_sku: '유효하지 않은 SKU',
  exact_source_exists: '기존 mapping_sources 중복',
  snapshot_mismatch: '스냅샷 불일치',
  inactive_mapping_code: '비활성 매핑코드',
  normalized_option_conflict: '옵션 정규화 중복',
  product_level_rule_conflict: '품번(opt="") 규칙 충돌',
  legacy_marketplace_conflict: '레거시 마켓ID 규칙',
  mapping_code_conflict: '기존 mapping_codes 충돌',
}

function formatOptionKey(optionId: string): string {
  if (optionId === '') return '(품번 전체 / opt="")'
  if (optionId === '__exact__') return '(옵션 없음 / __exact__)'
  return optionId
}

function formatOrderedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export interface OrderManualMappingPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  batchOrderIds: string[]
  batchLabel?: string | null
  refreshTrigger?: number
}

export function OrderManualMappingPanel({
  open,
  onOpenChange,
  batchOrderIds,
  batchLabel,
  refreshTrigger = 0,
}: OrderManualMappingPanelProps) {
  const [scope, setScope] = useState<'batch' | 'all'>(() => (batchOrderIds.length > 0 ? 'batch' : 'all'))
  const [marketplaceFilter, setMarketplaceFilter] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<UnmappedOrderListResult | null>(null)
  const [selectedItem, setSelectedItem] = useState<UnmappedOrderItemView | null>(null)
  const [rematching, setRematching] = useState(false)
  const [lastRematchBanner, setLastRematchBanner] = useState<{
    title: string
    summary: ManualMappingRematchSummary
    detail?: string
  } | null>(null)

  const prevBatchKeyRef = useRef('')
  const batchKey = batchOrderIds.join(',')

  useEffect(() => {
    if (batchKey && batchKey !== prevBatchKeyRef.current) {
      setScope('batch')
      prevBatchKeyRef.current = batchKey
    } else if (!batchKey) {
      setScope('all')
    }
  }, [batchKey])

  const loadUnmapped = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams()
      if (scope === 'batch' && batchOrderIds.length > 0) {
        params.set('orderIds', batchOrderIds.join(','))
      }
      if (marketplaceFilter) params.set('marketplaceId', marketplaceFilter)
      if (appliedQuery) params.set('q', appliedQuery)
      params.set('limit', '200')

      const res = await fetch(`/api/orders/manual-mapping/unmapped?${params.toString()}`, {
        cache: 'no-store',
      })
      const json = await res.json() as UnmappedOrderListResult & { error?: string }
      if (!res.ok) {
        setError(json.error ?? '미매핑 목록을 불러오지 못했습니다.')
        setData(null)
        return
      }
      setData(json)
    } catch {
      setError('미매핑 목록 조회 중 네트워크 오류가 발생했습니다.')
    } finally {
      setLoading(false)
    }
  }, [scope, batchOrderIds, marketplaceFilter, appliedQuery])

  useEffect(() => {
    if (!open) return
    void loadUnmapped()
  }, [open, loadUnmapped, refreshTrigger])

  const handleBulkRematch = async () => {
    const readyOrderIds = Array.from(new Set(
      (data?.items ?? [])
        .filter((item) => item.mappingState === 'ready')
        .map((item) => item.orderId),
    ))

    if (readyOrderIds.length === 0) return
    setRematching(true)
    setError(null)
    try {
      const res = await fetch('/api/orders/manual-mapping/rematch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderIds: readyOrderIds, scope: 'batch' }),
      })
      const json = await res.json() as ManualMappingRematchSummary & { error?: string }
      if (!res.ok) {
        setError(json.error ?? '재매칭 실행에 실패했습니다.')
        return
      }
      setLastRematchBanner({
        title: '매핑 가능 주문 재매칭 완료',
        summary: json,
      })
      await loadUnmapped()
    } catch {
      setError('재매칭 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setRematching(false)
    }
  }

  const summary = data?.summary

  if (!open) return null

  return (
    <section className="rounded-lg border bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-slate-50/80 px-4 py-3">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="size-4 text-blue-600" />
            <h2 className="text-sm font-semibold">미매핑 상품·옵션 수동 매핑</h2>
            {summary && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                미매핑 {summary.totalUnmappedOrders}주문 / {summary.totalUnmappedItems}건
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            주문번호·원본 상품명·옵션명·수량만 표시되며 고객 개인정보(이름·연락처·주소)는 조회·노출하지 않습니다.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {summary && summary.readyToRematchOrders > 0 && (
            <button
              type="button"
              onClick={() => void handleBulkRematch()}
              disabled={rematching || loading}
              className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {rematching ? '재매칭 중...' : `매핑 가능 건 재매칭 (${summary.readyToRematchOrders}주문)`}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadUnmapped()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-md border bg-white px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={`size-3 ${loading ? 'animate-spin' : ''}`} />
            새로고침
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-md border bg-white px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="수동 매핑 패널 접기"
          >
            접기
          </button>
        </div>
      </div>

      {/* 필터 바 */}
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/20 px-4 py-2 text-xs">
        {batchOrderIds.length > 0 && (
          <div className="inline-flex overflow-hidden rounded-md border bg-white">
            <button
              type="button"
              onClick={() => setScope('batch')}
              className={`px-2.5 py-1 text-xs font-medium ${
                scope === 'batch' ? 'bg-blue-600 text-white' : 'hover:bg-muted'
              }`}
            >
              방금 업로드 건{batchLabel ? ` (${batchLabel})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`border-l px-2.5 py-1 text-xs font-medium ${
                scope === 'all' ? 'bg-blue-600 text-white' : 'hover:bg-muted'
              }`}
            >
              전체 미매핑 신규 주문
            </button>
          </div>
        )}

        <select
          value={marketplaceFilter}
          onChange={(e) => setMarketplaceFilter(e.target.value)}
          className="rounded-md border bg-white px-2 py-1 text-xs"
          aria-label="쇼핑몰 필터"
        >
          <option value="">전체 쇼핑몰</option>
          {(data?.marketplaces ?? []).map((mkt) => (
            <option key={mkt.marketplaceId} value={mkt.marketplaceId}>
              {mkt.marketplaceName} ({mkt.count})
            </option>
          ))}
        </select>

        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            setAppliedQuery(searchInput.trim())
          }}
        >
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="주문번호 / 상품코드 / 상품명 / 옵션 검색"
            className="w-64 rounded-md border bg-white px-2 py-1 text-xs"
          />
          <button
            type="submit"
            className="rounded-md border bg-white px-2.5 py-1 text-xs font-medium hover:bg-muted"
          >
            검색
          </button>
          {appliedQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('')
                setAppliedQuery('')
              }}
              className="rounded-md border bg-white px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
            >
              초기화
            </button>
          )}
        </form>

        {summary && (
          <div className="ml-auto flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>수동 매핑 필요 <strong className="text-foreground">{summary.needsManualMappingItems}</strong>건</span>
            <span>·</span>
            <span>충돌 감지 <strong className={summary.conflictItems > 0 ? 'text-red-600' : 'text-foreground'}>{summary.conflictItems}</strong>건</span>
            <span>·</span>
            <span>즉시 재매칭 가능 <strong className="text-emerald-700">{summary.readyToRematchOrders}</strong>주문</span>
          </div>
        )}
      </div>

      {/* 최근 저장/재매칭 결과 배너 */}
      {lastRematchBanner && (
        <div className="border-b bg-emerald-50/70 px-4 py-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                <CheckCircle2 className="size-3.5 text-emerald-600" />
                {lastRematchBanner.title}
                {lastRematchBanner.detail && (
                  <span className="font-normal text-emerald-800">— {lastRematchBanner.detail}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-emerald-900">
                <span>재매칭 성공 <strong>{lastRematchBanner.summary.matchedOrders}</strong>주문</span>
                <span>실패/충돌 <strong className={lastRematchBanner.summary.failedOrders > 0 ? 'text-red-700' : ''}>{lastRematchBanner.summary.failedOrders}</strong>주문</span>
                <span>잔여 미매핑 <strong>{lastRematchBanner.summary.remainingUnmappedOrders}</strong>주문 ({lastRematchBanner.summary.remainingUnmappedItems}건)</span>
              </div>
              {lastRematchBanner.summary.failures.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-[11px] text-red-700">
                  {lastRematchBanner.summary.failures.slice(0, 5).map((failure) => (
                    <li key={failure.orderId}>
                      주문 {failure.marketplaceOrderId}: {failure.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLastRematchBanner(null)}
              className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
              aria-label="결과 배너 닫기"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="border-b bg-red-50 px-4 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* 미매핑 테이블 */}
      <div className="max-h-[420px] overflow-auto">
        {loading && !data ? (
          <div className="py-10 text-center text-xs text-muted-foreground">
            미매핑 상품·옵션 목록을 조회하는 중...
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted-foreground">
            {scope === 'batch' && batchOrderIds.length > 0
              ? '방금 업로드한 주문에 미매핑 건이 없습니다.'
              : '현재 미매핑 상태의 신규 주문이 없습니다.'}
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-[1] border-b bg-muted/60 text-[11px] text-muted-foreground">
              <tr>
                <th className="w-24 px-3 py-2 font-medium">상태</th>
                <th className="w-28 px-2 py-2 font-medium">쇼핑몰</th>
                <th className="w-40 px-2 py-2 font-medium">주문번호</th>
                <th className="w-36 px-2 py-2 font-medium">마켓 상품코드</th>
                <th className="px-2 py-2 font-medium">원본 상품명 / 옵션명</th>
                <th className="w-16 px-2 py-2 text-right font-medium">수량</th>
                <th className="w-20 px-2 py-2 text-center font-medium">동일키</th>
                <th className="w-24 px-3 py-2 text-right font-medium">매핑</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.items.map((item) => (
                <tr key={item.orderItemId} className="hover:bg-blue-50/30">
                  <td className="px-3 py-2 align-top">
                    {item.mappingState === 'conflict' ? (
                      <span className="inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                        <ShieldAlert className="size-3" />
                        충돌 감지
                      </span>
                    ) : item.mappingState === 'ready' ? (
                      <span className="inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                        재매칭 가능
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                        미매핑
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <div className="font-medium">{item.marketplaceName}</div>
                    <div className="text-[10px] text-muted-foreground">{formatOrderedAt(item.orderedAt)}</div>
                  </td>
                  <td className="px-2 py-2 align-top font-mono text-[11px]">
                    <div className="truncate" title={item.marketplaceOrderId}>{item.marketplaceOrderId}</div>
                  </td>
                  <td className="px-2 py-2 align-top font-mono text-[11px]">
                    <div className="truncate" title={item.derivedProductId || item.marketplaceItemId || '-'}>
                      {item.derivedProductId || item.marketplaceItemId || '-'}
                    </div>
                    {item.sku && item.sku !== item.derivedProductId && (
                      <div className="truncate text-[10px] text-muted-foreground">SKU: {item.sku}</div>
                    )}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <div className="font-medium text-foreground">{item.productName}</div>
                    {item.optionText ? (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">옵션: {item.optionText}</div>
                    ) : (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">옵션 없음</div>
                    )}
                    {item.preflightConflicts.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {item.preflightConflicts.map((conflict, idx) => (
                          <span
                            key={`${conflict.code}-${idx}`}
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              conflict.severity === 'blocking'
                                ? 'bg-red-50 text-red-700 ring-1 ring-red-200'
                                : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                            }`}
                            title={conflict.message}
                          >
                            {CONFLICT_CODE_LABELS[conflict.code]}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right align-top font-semibold tabular-nums">
                    {item.quantity}
                  </td>
                  <td className="px-2 py-2 text-center align-top tabular-nums text-muted-foreground">
                    {item.relatedOrderCount}주문
                  </td>
                  <td className="px-3 py-2 text-right align-top">
                    <button
                      type="button"
                      onClick={() => setSelectedItem(item)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                        item.mappingState === 'conflict'
                          ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                          : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                      }`}
                    >
                      {item.mappingState === 'conflict' ? '충돌 확인' : '수동 매핑'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selectedItem && (
        <ManualMappingEditorModal
          item={selectedItem}
          batchOrderIds={batchOrderIds}
          onClose={() => setSelectedItem(null)}
          onSaved={async (saved) => {
            setLastRematchBanner({
              title: saved.action === 'attached'
                ? `기존 매핑코드(${saved.mappingCode.code})에 연결 및 재매칭 완료`
                : `신규 매핑코드(${saved.mappingCode.code}) 저장 및 재매칭 완료`,
              detail: saved.mappingCode.components.map((c) => `${c.sku}×${c.quantity}`).join(' + '),
              summary: saved.rematch,
            })
            await loadUnmapped()
          }}
        />
      )}
    </section>
  )
}

function ManualMappingEditorModal({
  item,
  batchOrderIds,
  onClose,
  onSaved,
}: {
  item: UnmappedOrderItemView
  batchOrderIds: string[]
  onClose: () => void
  onSaved: (result: ManualMappingSaveResult) => Promise<void>
}) {
  const [matchMode, setMatchMode] = useState<ManualMappingMatchMode>('option')
  const [mappingName, setMappingName] = useState(item.productName)
  const [requestedCode, setRequestedCode] = useState('')
  const [note, setNote] = useState('')
  const [skuQuery, setSkuQuery] = useState('')
  const [skuResults, setSkuResults] = useState<ProductSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const [components, setComponents] = useState<ComponentDraft[]>([])
  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<ManualMappingCheckResult | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveResult, setSaveResult] = useState<ManualMappingSaveResult | null>(null)

  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = setTimeout(() => searchInputRef.current?.focus(), 80)
    return () => clearTimeout(timer)
  }, [])

  const runSkuSearch = useCallback(async (q: string) => {
    const trimmed = q.trim()
    if (!trimmed) {
      setSkuResults([])
      setSearched(false)
      return
    }
    setSearching(true)
    try {
      const res = await fetch(`/api/products/search?q=${encodeURIComponent(trimmed)}&mode=option`, {
        cache: 'no-store',
      })
      if (!res.ok) {
        setSkuResults([])
        setSearched(true)
        return
      }
      const json = await res.json() as { results?: ProductSearchResult[] }
      setSkuResults(json.results ?? [])
      setSearched(true)
    } finally {
      setSearching(false)
    }
  }, [])

  const handleQueryChange = (value: string) => {
    setSkuQuery(value)
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    searchDebounceRef.current = setTimeout(() => void runSkuSearch(value), 250)
  }

  const runConflictCheck = useCallback(async () => {
    setChecking(true)
    setCheckError(null)
    try {
      const res = await fetch('/api/orders/manual-mapping/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orderItemId: item.orderItemId,
          marketplaceId: item.marketplaceId,
          marketplaceProductId: item.derivedProductId || item.marketplaceItemId || '',
          marketplaceOptionId: matchMode === 'product' ? '' : item.derivedOptionId,
          matchMode,
          productNameSnapshot: item.productName,
          optionNameSnapshot: item.optionText,
          requestedCode: requestedCode.trim() || null,
          components: components.map((c) => ({ sku: c.sku, quantity: c.quantity })),
        }),
      })
      const json = await res.json() as ManualMappingCheckResult & { error?: string }
      if (!res.ok) {
        setCheckError(json.error ?? '충돌 점검에 실패했습니다.')
        setCheckResult(null)
        return
      }
      setCheckResult(json)
    } catch {
      setCheckError('충돌 점검 중 네트워크 오류가 발생했습니다.')
    } finally {
      setChecking(false)
    }
  }, [item, matchMode, requestedCode, components])

  useEffect(() => {
    const timer = setTimeout(() => {
      void runConflictCheck()
    }, 200)
    return () => clearTimeout(timer)
  }, [runConflictCheck])

  const addComponent = (product: ProductSearchResult) => {
    setSaveError(null)
    setComponents((prev) => {
      const idx = prev.findIndex((c) => c.sku === product.internalSku)
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c))
      }
      return [
        ...prev,
        {
          sku: product.internalSku,
          quantity: 1,
          productName: product.name,
          optionName: product.optionHint ?? product.optionName ?? null,
        },
      ]
    })
  }

  const updateComponentQty = (sku: string, rawQty: number) => {
    const nextQty = Number.isFinite(rawQty) ? Math.max(1, Math.min(10000, Math.floor(rawQty))) : 1
    setComponents((prev) => prev.map((c) => (c.sku === sku ? { ...c, quantity: nextQty } : c)))
  }

  const removeComponent = (sku: string) => {
    setComponents((prev) => prev.filter((c) => c.sku !== sku))
  }

  const handleSave = async () => {
    if (components.length === 0) {
      setSaveError('최소 1개 이상의 SKU 구성품을 추가해 주세요.')
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const res = await fetch('/api/orders/manual-mapping', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orderItemId: item.orderItemId,
          marketplaceId: item.marketplaceId,
          marketplaceProductId: item.derivedProductId || item.marketplaceItemId || '',
          marketplaceOptionId: matchMode === 'product' ? '' : item.derivedOptionId,
          matchMode,
          productNameSnapshot: item.productName,
          optionNameSnapshot: item.optionText,
          requestedCode: requestedCode.trim() || null,
          name: mappingName.trim() || item.productName,
          note: note.trim() || null,
          components: components.map((c) => ({ sku: c.sku, quantity: c.quantity })),
          rematch: true,
          rematchOrderIds: Array.from(new Set([item.orderId, ...item.relatedOrderIds, ...batchOrderIds])),
        }),
      })
      const json = await res.json() as ManualMappingSaveResult & {
        error?: string
        conflicts?: ManualMappingConflict[]
      }
      if (!res.ok) {
        setSaveError(json.error ?? '수동 매핑 저장에 실패했습니다.')
        if (Array.isArray(json.conflicts)) {
          setCheckResult((prev) => (prev ? { ...prev, canSave: false, saveStrategy: 'blocked', conflicts: json.conflicts! } : prev))
        }
        return
      }
      setSaveResult(json)
      await onSaved(json)
    } catch {
      setSaveError('저장 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setSaving(false)
    }
  }

  const blockingConflicts = useMemo(
    () => (checkResult?.conflicts ?? []).filter((c) => c.severity === 'blocking'),
    [checkResult],
  )
  const warningConflicts = useMemo(
    () => (checkResult?.conflicts ?? []).filter((c) => c.severity === 'warning'),
    [checkResult],
  )
  const totalUnitPerOrder = useMemo(
    () => components.reduce((sum, c) => sum + c.quantity, 0),
    [components],
  )

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b bg-slate-50 px-5 py-3.5">
          <div>
            <h3 className="text-base font-semibold">수동 상품·옵션 매핑 및 재매칭</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              기존 매핑 규칙은 절대 덮어쓰지 않으며, 원본 주문의 상품명·옵션·수량은 그대로 보존됩니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            aria-label="닫기"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-[340px_1fr]">
          {/* 좌측: 선택 주문 정보 + 충돌 점검 결과 */}
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border bg-muted/20 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-foreground">대상 미매핑 상품</span>
                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-800">
                  {item.marketplaceName}
                </span>
              </div>
              <dl className="space-y-1.5 text-[11px]">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">주문번호</dt>
                  <dd className="font-mono font-medium">{item.marketplaceOrderId}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">마켓 상품코드</dt>
                  <dd className="font-mono font-medium">{item.derivedProductId || item.marketplaceItemId || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">원본 수량</dt>
                  <dd className="font-semibold tabular-nums">{item.quantity}개</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">원본 상품명</dt>
                  <dd className="mt-0.5 rounded border bg-white px-2 py-1 font-medium">{item.productName}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">원본 옵션명</dt>
                  <dd className="mt-0.5 rounded border bg-white px-2 py-1 text-muted-foreground">
                    {item.optionText || '(옵션 없음)'}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 매핑 범위 & 코드 설정 */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="font-semibold text-foreground">매핑 키 설정</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setMatchMode('option')}
                  disabled={saving || Boolean(saveResult)}
                  className={`rounded-md border px-2 py-1.5 text-left text-[11px] font-medium ${
                    matchMode === 'option'
                      ? 'border-blue-500 bg-blue-50 text-blue-800'
                      : 'bg-white hover:bg-muted'
                  }`}
                >
                  단품/옵션 매핑
                </button>
                <button
                  type="button"
                  onClick={() => setMatchMode('product')}
                  disabled={saving || Boolean(saveResult)}
                  className={`rounded-md border px-2 py-1.5 text-left text-[11px] font-medium ${
                    matchMode === 'product'
                      ? 'border-blue-500 bg-blue-50 text-blue-800'
                      : 'bg-white hover:bg-muted'
                  }`}
                >
                  품번 매핑 (opt=&quot;&quot;)
                </button>
              </div>
              <div className="rounded bg-muted/40 px-2 py-1.5 font-mono text-[10px] text-muted-foreground">
                등록 키: {item.marketplaceId} / {item.derivedProductId || '-'} /{' '}
                {formatOptionKey(matchMode === 'product' ? '' : item.derivedOptionId)}
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground">매핑코드명 (신규 생성 시)</label>
                <input
                  type="text"
                  value={mappingName}
                  onChange={(e) => setMappingName(e.target.value)}
                  disabled={saving || Boolean(saveResult)}
                  className="w-full rounded border bg-white px-2 py-1 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground">
                  지정 매핑코드 (선택 · 비우면 동일 구성 자동 연결)
                </label>
                <input
                  type="text"
                  value={requestedCode}
                  onChange={(e) => setRequestedCode(e.target.value)}
                  placeholder="자동 attach-or-create"
                  disabled={saving || Boolean(saveResult)}
                  className="w-full rounded border bg-white px-2 py-1 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground">메모 (선택)</label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="예: 세트 2+1 수동매핑"
                  disabled={saving || Boolean(saveResult)}
                  className="w-full rounded border bg-white px-2 py-1 text-xs"
                />
              </div>
            </div>

            {/* 사전 충돌 점검 결과 */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">기존 규칙 사전 충돌 점검</span>
                <button
                  type="button"
                  onClick={() => void runConflictCheck()}
                  disabled={checking || saving}
                  className="rounded border px-2 py-0.5 text-[10px] hover:bg-muted disabled:opacity-50"
                >
                  {checking ? '점검 중...' : '재점검'}
                </button>
              </div>

              {checkError && (
                <div className="rounded border border-red-200 bg-red-50 p-2 text-[11px] text-red-700">
                  {checkError}
                </div>
              )}

              {blockingConflicts.length > 0 && (
                <div className="space-y-2 rounded-md border border-red-300 bg-red-50 p-2.5 text-[11px] text-red-800">
                  <div className="flex items-center gap-1.5 font-semibold text-red-900">
                    <ShieldAlert className="size-3.5 shrink-0" />
                    충돌 감지 — 기존 규칙 덮어쓰기 차단 ({blockingConflicts.length}건)
                  </div>
                  {blockingConflicts.map((conflict, idx) => (
                    <div key={`${conflict.code}-${idx}`} className="rounded border border-red-200 bg-white/80 p-2">
                      <div className="font-semibold text-red-800">{CONFLICT_CODE_LABELS[conflict.code]}</div>
                      <p className="mt-0.5 text-red-700">{conflict.message}</p>
                      {conflict.existingRule && (
                        <div className="mt-1.5 space-y-0.5 border-t border-red-100 pt-1 text-[10px] text-muted-foreground">
                          <div>
                            기존 코드: <strong className="font-mono text-foreground">{conflict.existingRule.code}</strong> ({conflict.existingRule.name})
                          </div>
                          <div>
                            기존 키: <span className="font-mono">{conflict.existingRule.marketplaceId} / {conflict.existingRule.marketplaceProductId} / {formatOptionKey(conflict.existingRule.marketplaceOptionId)}</span>
                          </div>
                          {conflict.existingRule.components.length > 0 && (
                            <div>
                              기존 구성: {conflict.existingRule.components.map((c) => `${c.sku}×${c.quantity}`).join(' + ')}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {warningConflicts.length > 0 && (
                <div className="space-y-1.5 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="size-3.5 shrink-0 text-amber-600" />
                    참고 알림 ({warningConflicts.length}건)
                  </div>
                  {warningConflicts.map((conflict, idx) => (
                    <div key={`${conflict.code}-${idx}`} className="rounded border border-amber-200/80 bg-white/70 p-2">
                      <div className="font-medium">{CONFLICT_CODE_LABELS[conflict.code]}</div>
                      <p className="mt-0.5 text-[10px] text-amber-900">{conflict.message}</p>
                      {conflict.existingRule && conflict.existingRule.components.length > 0 && (
                        <div className="mt-1 text-[10px] text-muted-foreground">
                          참고 구성: {conflict.existingRule.components.map((c) => `${c.sku}×${c.quantity}`).join(' + ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {checkResult && blockingConflicts.length === 0 && (
                <div className="rounded-md border border-emerald-200 bg-emerald-50/70 p-2.5 text-[11px] text-emerald-900">
                  <div className="font-semibold">
                    {components.length === 0
                      ? '충돌 없음 — 우측에서 내부 SKU를 선택해 주세요.'
                      : checkResult.saveStrategy === 'attach' && checkResult.attachTarget
                        ? `안전 연결 예정 (attach): 기존 매핑코드 ${checkResult.attachTarget.code}`
                        : '안전 생성 예정 (create): 신규 매핑코드 생성'}
                  </div>
                  <div className="mt-1 text-[10px] text-emerald-800">
                    저장 후 자동 재매칭 대상 미매핑 주문: <strong>{checkResult.matchingUnmappedOrderCount}주문</strong>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 우측: SKU 검색 + 단품/세트 구성품 지정 + 저장 결과 */}
          <div className="flex min-h-0 flex-col space-y-3 text-xs">
            {saveResult ? (
              <div className="space-y-3 rounded-lg border border-emerald-300 bg-emerald-50/60 p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                  <CheckCircle2 className="size-4 text-emerald-600" />
                  {saveResult.action === 'attached' ? '기존 매핑코드에 안전 연결 완료' : '신규 매핑코드 생성 완료'}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded border bg-white p-2.5">
                    <div className="text-[10px] text-muted-foreground">매핑코드</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold">{saveResult.mappingCode.code}</div>
                  </div>
                  <div className="rounded border bg-white p-2.5">
                    <div className="text-[10px] text-muted-foreground">재매칭 성공</div>
                    <div className="mt-0.5 text-sm font-semibold text-emerald-700">
                      {saveResult.rematch.matchedOrders}주문
                    </div>
                  </div>
                  <div className="rounded border bg-white p-2.5">
                    <div className="text-[10px] text-muted-foreground">실패/충돌</div>
                    <div className={`mt-0.5 text-sm font-semibold ${saveResult.rematch.failedOrders > 0 ? 'text-red-600' : ''}`}>
                      {saveResult.rematch.failedOrders}주문
                    </div>
                  </div>
                  <div className="rounded border bg-white p-2.5">
                    <div className="text-[10px] text-muted-foreground">잔여 미매핑</div>
                    <div className="mt-0.5 text-sm font-semibold">
                      {saveResult.rematch.remainingUnmappedOrders}주문 ({saveResult.rematch.remainingUnmappedItems}건)
                    </div>
                  </div>
                </div>
                <div className="rounded border bg-white p-2.5 text-[11px]">
                  <div className="font-medium text-muted-foreground">저장된 SKU 구성</div>
                  <ul className="mt-1 space-y-0.5">
                    {saveResult.mappingCode.components.map((component) => (
                      <li key={component.sku} className="flex items-center justify-between">
                        <span className="font-mono">{component.sku} — {component.productName ?? component.sku}{component.optionName ? ` (${component.optionName})` : ''}</span>
                        <span className="font-semibold">× {component.quantity}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                {saveResult.rematch.failures.length > 0 && (
                  <div className="rounded border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-700">
                    <div className="font-semibold">재매칭 실패 사유</div>
                    <ul className="mt-1 space-y-0.5">
                      {saveResult.rematch.failures.map((failure) => (
                        <li key={failure.orderId}>
                          주문 {failure.marketplaceOrderId}: {failure.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <>
                {/* 선택된 SKU 구성품 (단품 / 다중 세트) */}
                <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-blue-950">매핑할 내부 SKU 구성</span>
                      {components.length > 0 && (
                        <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-medium text-blue-800">
                          {components.length > 1
                            ? `다중 세트 (${components.length}종 · 주문당 총 ${totalUnitPerOrder}개)`
                            : totalUnitPerOrder > 1
                              ? `복수 수량 (1종 × ${totalUnitPerOrder}개)`
                              : '단품 (1종 × 1개)'}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-blue-800">
                      단품은 1개, 세트는 여러 SKU를 추가하고 수량을 지정하세요
                    </span>
                  </div>

                  {components.length === 0 ? (
                    <div className="rounded border border-dashed border-blue-200 bg-white/80 px-3 py-4 text-center text-[11px] text-muted-foreground">
                      아래에서 내부 SKU 또는 상품명을 검색해 추가해 주세요.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {components.map((component) => (
                        <div
                          key={component.sku}
                          className="grid grid-cols-[1fr_92px_92px_28px] items-center gap-2 rounded border bg-white px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-mono text-xs font-semibold">{component.sku}</div>
                            <div className="truncate text-[10px] text-muted-foreground">
                              {component.productName}
                              {component.optionName ? ` · ${component.optionName}` : ''}
                            </div>
                          </div>
                          <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                            <span>구성</span>
                            <input
                              type="number"
                              min={1}
                              max={10000}
                              value={component.quantity}
                              onChange={(e) => updateComponentQty(component.sku, Number.parseInt(e.target.value, 10))}
                              disabled={saving}
                              aria-label={`${component.sku} 구성 수량`}
                              className="w-14 rounded border px-1.5 py-1 text-right text-xs font-semibold tabular-nums text-foreground"
                            />
                          </label>
                          <div className="text-right text-[10px] tabular-nums text-muted-foreground">
                            전개: <strong className="text-foreground">{component.quantity * item.quantity}</strong>개
                          </div>
                          <button
                            type="button"
                            onClick={() => removeComponent(component.sku)}
                            disabled={saving}
                            className="rounded p-1 text-muted-foreground hover:bg-red-50 hover:text-red-600"
                            aria-label={`${component.sku} 제거`}
                          >
                            <X className="size-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* SKU 검색 */}
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-white">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
                      void runSkuSearch(skuQuery)
                    }}
                    className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2"
                  >
                    <Search className="size-3.5 text-muted-foreground" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={skuQuery}
                      onChange={(e) => handleQueryChange(e.target.value)}
                      placeholder="사스 내부 SKU, 상품명, 옵션명 검색 (예: 112226, 라이터)"
                      disabled={saving}
                      className="flex-1 rounded border bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={searching || saving}
                      className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                      {searching ? '검색 중...' : '검색'}
                    </button>
                  </form>

                  <div className="max-h-72 flex-1 overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 z-[1] border-b bg-muted/50 text-[11px] text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-1.5 font-medium">내부 SKU</th>
                          <th className="px-2.5 py-1.5 font-medium">상품명 / 옵션</th>
                          <th className="w-16 px-2.5 py-1.5 text-right font-medium">가용재고</th>
                          <th className="w-16 px-2.5 py-1.5 text-center font-medium">선택</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {searching ? (
                          <tr>
                            <td colSpan={4} className="py-8 text-center text-muted-foreground">
                              SKU를 검색하는 중...
                            </td>
                          </tr>
                        ) : !searched ? (
                          <tr>
                            <td colSpan={4} className="py-8 text-center text-muted-foreground">
                              내부 SKU 또는 상품명을 입력해 검색하세요.
                            </td>
                          </tr>
                        ) : skuResults.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-8 text-center text-muted-foreground">
                              일치하는 상품/SKU가 없습니다.
                            </td>
                          </tr>
                        ) : (
                          skuResults.map((product) => {
                            const selectedEntry = components.find((c) => c.sku === product.internalSku)
                            return (
                              <tr key={`${product.id}-${product.internalSku}`} className="hover:bg-muted/30">
                                <td className="px-2.5 py-1.5 font-mono text-[11px] font-medium">
                                  {product.internalSku}
                                </td>
                                <td className="px-2.5 py-1.5">
                                  <div className="truncate font-medium">{product.name}</div>
                                  {product.optionHint && (
                                    <div className="truncate text-[10px] text-muted-foreground">
                                      {product.optionHint}
                                    </div>
                                  )}
                                </td>
                                <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                                  {product.availableStock ?? '-'}
                                </td>
                                <td className="px-2.5 py-1.5 text-center">
                                  <button
                                    type="button"
                                    onClick={() => addComponent(product)}
                                    disabled={saving}
                                    className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                                  >
                                    {selectedEntry ? `+1 (${selectedEntry.quantity})` : '추가'}
                                  </button>
                                </td>
                              </tr>
                            )
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            {saveError && (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {saveError}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t bg-muted/20 px-5 py-3 text-xs">
          <span className="text-muted-foreground">
            {saveResult
              ? '매핑 저장 및 재매칭이 완료되었습니다.'
              : '저장 시 단일 트랜잭션으로 매핑 규칙을 등록하고 연결 미매핑 주문을 자동 재매칭합니다.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-md border bg-white px-3.5 py-1.5 font-medium hover:bg-muted disabled:opacity-50"
            >
              {saveResult ? '닫기' : '취소'}
            </button>
            {!saveResult && (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={
                  saving
                  || checking
                  || components.length === 0
                  || !checkResult
                  || !checkResult.canSave
                }
                className="rounded-md bg-primary px-4 py-1.5 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {saving
                  ? '저장 및 재매칭 중...'
                  : checkResult?.saveStrategy === 'attach'
                    ? '기존 코드 연결 및 재매칭'
                    : '매핑 저장 및 재매칭'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
