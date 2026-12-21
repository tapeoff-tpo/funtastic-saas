'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Eye, Layers, PauseCircle, Plus, Search, ShieldAlert, Trash2, X } from 'lucide-react'
import type { UnmappedOrderItemView } from '@/lib/orders/manual-mapping'
import type {
  ExistingSetTemplateView,
  PreMappingSetDefinitionSource,
  PreMappingSetSplitCommitResult,
  PreMappingSetSplitPreviewResult,
} from '@/lib/orders/pre-mapping-set-split'

interface ComponentRowDraft {
  id: string
  componentName: string
  optionText: string
  unitQuantity: number
  skuHint: string
}

interface ProductSearchHint {
  id: string
  internalSku: string
  name: string
  optionName: string | null
  optionHint: string | null
}

function makeDraftRow(partial?: Partial<Omit<ComponentRowDraft, 'id'>>): ComponentRowDraft {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    componentName: partial?.componentName ?? '',
    optionText: partial?.optionText ?? '',
    unitQuantity: partial?.unitQuantity ?? 1,
    skuHint: partial?.skuHint ?? '',
  }
}

function serializeDraftForPreview(rows: ComponentRowDraft[]): string {
  return JSON.stringify(
    rows.map((row) => ({
      componentName: row.componentName.trim(),
      optionText: row.optionText.trim(),
      unitQuantity: row.unitQuantity,
      skuHint: row.skuHint.trim(),
    })),
  )
}

export interface PreMappingSetSplitModalProps {
  item: UnmappedOrderItemView
  onClose: () => void
  onCommitted: (result: PreMappingSetSplitCommitResult) => Promise<void>
  onHeld: (reason: string) => Promise<void>
}

export function PreMappingSetSplitModal({
  item,
  onClose,
  onCommitted,
  onHeld,
}: PreMappingSetSplitModalProps) {
  const [rows, setRows] = useState<ComponentRowDraft[]>(() => [
    makeDraftRow({ unitQuantity: 1 }),
    makeDraftRow({ unitQuantity: 1 }),
  ])
  const [definitionSource, setDefinitionSource] = useState<PreMappingSetDefinitionSource>('manual')
  const [sourceMappingCodeId, setSourceMappingCodeId] = useState<string | null>(null)
  const [sourceMappingCode, setSourceMappingCode] = useState<string | null>(null)

  const [templateSearch, setTemplateSearch] = useState('')
  const [loadingInitial, setLoadingInitial] = useState(true)
  const [templates, setTemplates] = useState<ExistingSetTemplateView[]>([])

  const [previewing, setPreviewing] = useState(false)
  const [previewResult, setPreviewResult] = useState<PreMappingSetSplitPreviewResult | null>(null)
  const [previewedSignature, setPreviewedSignature] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [committing, setCommitting] = useState(false)
  const [holding, setHolding] = useState(false)
  const [holdReason, setHoldReason] = useState('')
  const [showHoldBox, setShowHoldBox] = useState(false)

  // Optional SKU hint search helper
  const [skuHelperRowId, setSkuHelperRowId] = useState<string | null>(null)
  const [skuSearchQuery, setSkuSearchQuery] = useState('')
  const [skuSearchResults, setSkuSearchResults] = useState<ProductSearchHint[]>([])
  const [skuSearching, setSkuSearching] = useState(false)

  const currentSignature = useMemo(() => serializeDraftForPreview(rows), [rows])
  const isPreviewUpToDate = Boolean(
    previewResult
    && previewResult.canSplit
    && previewedSignature === currentSignature,
  )

  const fetchPreview = useCallback(async (options?: {
    withComponents?: boolean
    searchQuery?: string
    rowsOverride?: ComponentRowDraft[]
  }) => {
    const useComponents = options?.withComponents ?? false
    const targetRows = options?.rowsOverride ?? rows
    if (useComponents) setPreviewing(true)
    else setLoadingInitial(true)
    setError(null)

    try {
      const payload: Record<string, unknown> = {
        orderId: item.orderId,
        orderItemId: item.orderItemId,
      }
      if (options?.searchQuery !== undefined) {
        payload.searchQuery = options.searchQuery.trim() || null
      } else if (templateSearch.trim()) {
        payload.searchQuery = templateSearch.trim()
      }
      if (useComponents) {
        payload.components = targetRows.map((row) => ({
          componentName: row.componentName.trim(),
          optionText: row.optionText.trim() || null,
          unitQuantity: Number.isFinite(row.unitQuantity) ? Math.floor(row.unitQuantity) : 0,
          skuHint: row.skuHint.trim() || null,
        }))
      }

      const res = await fetch('/api/orders/manual-mapping/set-split/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json() as PreMappingSetSplitPreviewResult & { error?: string }
      if (!res.ok) {
        setError(json.error ?? '세트 분리 미리보기를 불러오지 못했습니다.')
        if (useComponents) {
          setPreviewResult(null)
          setPreviewedSignature(null)
        }
        return
      }
      setTemplates(json.existingSetTemplates ?? [])
      setPreviewResult(json)
      if (useComponents) {
        setPreviewedSignature(serializeDraftForPreview(targetRows))
      } else {
        setPreviewedSignature(null)
      }
    } catch {
      setError('세트 분리 미리보기 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setLoadingInitial(false)
      setPreviewing(false)
    }
  }, [item.orderId, item.orderItemId, rows, templateSearch])

  useEffect(() => {
    void fetchPreview({ withComponents: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.orderId, item.orderItemId])

  const applyTemplate = (template: ExistingSetTemplateView) => {
    const nextRows = template.components.map((comp) =>
      makeDraftRow({
        componentName: comp.componentName,
        optionText: comp.optionText ?? '',
        unitQuantity: comp.unitQuantity,
        skuHint: comp.skuHint ?? '',
      }),
    )
    setRows(nextRows)
    setDefinitionSource(template.source)
    setSourceMappingCodeId(template.source === 'existing-mapping-code' ? template.id : null)
    setSourceMappingCode(template.code)
    setPreviewedSignature(null)
    void fetchPreview({ withComponents: true, rowsOverride: nextRows })
  }

  const updateRow = (id: string, patch: Partial<Omit<ComponentRowDraft, 'id'>>) => {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)))
    setPreviewedSignature(null)
    setError(null)
  }

  const addRow = () => {
    setRows((prev) => [...prev, makeDraftRow({ unitQuantity: 1 })])
    setPreviewedSignature(null)
  }

  const removeRow = (id: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((row) => row.id !== id)))
    setPreviewedSignature(null)
  }

  const searchSkuHints = async (q: string) => {
    const trimmed = q.trim()
    if (!trimmed) {
      setSkuSearchResults([])
      return
    }
    setSkuSearching(true)
    try {
      const res = await fetch(`/api/products/search?q=${encodeURIComponent(trimmed)}&mode=option`, {
        cache: 'no-store',
      })
      if (!res.ok) {
        setSkuSearchResults([])
        return
      }
      const json = await res.json() as { results?: ProductSearchHint[] }
      setSkuSearchResults(json.results ?? [])
    } finally {
      setSkuSearching(false)
    }
  }

  const handleCommit = async () => {
    if (!isPreviewUpToDate) {
      setError('먼저 "분리 결과 미리보기"를 실행해 전개 수량을 확인해 주세요.')
      return
    }
    setCommitting(true)
    setError(null)
    try {
      const res = await fetch('/api/orders/manual-mapping/set-split', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orderId: item.orderId,
          orderItemId: item.orderItemId,
          definitionSource,
          sourceMappingCodeId,
          sourceMappingCode,
          components: rows.map((row) => ({
            componentName: row.componentName.trim(),
            optionText: row.optionText.trim() || null,
            unitQuantity: Math.max(1, Math.floor(row.unitQuantity)),
            skuHint: row.skuHint.trim() || null,
          })),
        }),
      })
      const json = await res.json() as PreMappingSetSplitCommitResult & { error?: string }
      if (!res.ok) {
        setError(json.error ?? '세트 분리 확정에 실패했습니다.')
        return
      }
      await onCommitted(json)
      onClose()
    } catch {
      setError('세트 분리 확정 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setCommitting(false)
    }
  }

  const handleHoldUnconfirmed = async () => {
    setHolding(true)
    setError(null)
    try {
      const res = await fetch('/api/orders/manual-mapping/set-hold', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orderId: item.orderId,
          action: 'hold',
          reason: holdReason.trim() || '구성품 미확정 (추측·단품 매핑 보류)',
        }),
      })
      const json = await res.json() as { reason?: string; error?: string }
      if (!res.ok) {
        setError(json.error ?? '미확정 세트 보류 처리에 실패했습니다.')
        return
      }
      await onHeld(json.reason ?? '구성품 미확정')
      onClose()
    } catch {
      setError('보류 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setHolding(false)
    }
  }

  const busy = committing || holding

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b bg-indigo-50/70 px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="size-4 text-indigo-600" />
              <h3 className="text-base font-semibold text-indigo-950">매핑 전 세트 구성 확인 및 분리</h3>
            </div>
            <p className="mt-0.5 text-xs text-indigo-900/80">
              세트 주문을 구성품과 수량으로 먼저 분리한 뒤 각 구성품을 매핑합니다. 업로드 원본 주문/품목은 덮어쓰기·삭제 없이 보존됩니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            aria-label="닫기"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* 원본 세트 주문 요약 */}
          <div className="rounded-lg border bg-muted/20 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">원본 세트 주문 (분리 확정 시 그대로 보존)</span>
              <div className="flex items-center gap-1.5">
                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-800">
                  {item.marketplaceName}
                </span>
                <span className="rounded bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-900 tabular-nums">
                  주문 수량: {item.quantity}세트
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-3">
              <div>
                <span className="text-muted-foreground">주문번호: </span>
                <span className="font-mono font-medium">{item.marketplaceOrderId}</span>
              </div>
              <div>
                <span className="text-muted-foreground">상품코드: </span>
                <span className="font-mono font-medium">{item.derivedProductId || item.marketplaceItemId || '-'}</span>
              </div>
              <div>
                <span className="text-muted-foreground">원본 상품 / 옵션: </span>
                <span className="font-medium">{item.productName}</span>
                {item.optionText && <span className="text-muted-foreground"> ({item.optionText})</span>}
              </div>
            </div>
          </div>

          {/* 차단 상태 안내 (이미 분리됨 등) */}
          {previewResult?.blockingCode && previewResult.blockingCode !== 'invalid_components' && (
            <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-red-600" />
              <div>
                <div className="font-semibold">세트 분리 차단</div>
                <p className="mt-0.5">{previewResult.blockingReason}</p>
              </div>
            </div>
          )}

          {/* (a) 기존 확정 세트 구성 확인 */}
          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-foreground">1. 기존 확정 세트 구성 확인 (선택)</div>
                <p className="text-[11px] text-muted-foreground">
                  기존 세트 매핑코드나 이전 분리 이력이 있으면 불러와서 확인·수정할 수 있습니다.
                </p>
              </div>
              <form
                className="flex items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  void fetchPreview({ withComponents: false, searchQuery: templateSearch })
                }}
              >
                <input
                  type="text"
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                  placeholder="기존 세트 매핑코드/상품명 검색"
                  className="w-52 rounded border bg-white px-2 py-1 text-[11px]"
                />
                <button
                  type="submit"
                  disabled={loadingInitial}
                  className="inline-flex items-center gap-1 rounded border bg-white px-2 py-1 text-[11px] font-medium hover:bg-muted disabled:opacity-50"
                >
                  <Search className="size-3" />
                  조회
                </button>
              </form>
            </div>

            {loadingInitial ? (
              <div className="py-2 text-[11px] text-muted-foreground">기존 확정 세트 구성을 확인하는 중...</div>
            ) : templates.length === 0 ? (
              <div className="rounded border border-dashed bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
                일치하는 기존 확정 세트 구성이 없습니다. 아래에서 구성품명과 단위수량을 직접 입력하거나, 미확정 시 보류 처리하세요.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {templates.map((tpl) => (
                  <div
                    key={`${tpl.source}-${tpl.id}`}
                    className="flex flex-col justify-between gap-2 rounded-md border bg-slate-50/70 p-2.5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">{tpl.name}</span>
                        <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-800">
                          {tpl.source === 'existing-mapping-code' ? `매핑코드 ${tpl.code}` : '이전 분리 이력'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-muted-foreground">{tpl.matchReason}</div>
                      <ul className="mt-1.5 space-y-0.5 text-[11px]">
                        {tpl.components.map((comp, idx) => (
                          <li key={idx} className="flex items-center justify-between gap-2">
                            <span className="truncate">
                              {comp.componentName}
                              {comp.optionText ? ` (${comp.optionText})` : ''}
                              {comp.skuHint ? ` [${comp.skuHint}]` : ''}
                            </span>
                            <span className="shrink-0 font-mono font-semibold">
                              단위 {comp.unitQuantity} × {item.quantity} = {comp.unitQuantity * item.quantity}개
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      disabled={busy}
                      className="self-end rounded border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      이 구성 불러오기
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* (b) 구성품명 / 옵션 / 단위수량 / SKU 힌트 입력 */}
          <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/30 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-indigo-950">2. 세트 구성품 및 세트당 단위수량 입력</div>
                <p className="text-[11px] text-indigo-900/80">
                  예: 티포트 1개 + 티컵 2개 구성, 주문 {item.quantity}세트 → 티포트 {1 * item.quantity}개, 티컵 {2 * item.quantity}개
                </p>
              </div>
              <button
                type="button"
                onClick={addRow}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-800 hover:bg-indigo-50"
              >
                <Plus className="size-3" />
                구성품 추가
              </button>
            </div>

            <div className="space-y-2">
              {rows.map((row, idx) => (
                <div key={row.id} className="rounded-md border bg-white p-2.5">
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-[24px_1.4fr_1fr_92px_1fr_96px_28px] md:items-center">
                    <div className="text-center font-mono text-[11px] text-muted-foreground">#{idx + 1}</div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-muted-foreground">구성품명 *</label>
                      <input
                        type="text"
                        value={row.componentName}
                        onChange={(e) => updateRow(row.id, { componentName: e.target.value })}
                        placeholder="예: 티포트"
                        disabled={busy}
                        className="w-full rounded border px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-muted-foreground">옵션 (선택)</label>
                      <input
                        type="text"
                        value={row.optionText}
                        onChange={(e) => updateRow(row.id, { optionText: e.target.value })}
                        placeholder="예: 화이트"
                        disabled={busy}
                        className="w-full rounded border px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-muted-foreground">단위수량 *</label>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        value={row.unitQuantity}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10)
                          updateRow(row.id, { unitQuantity: Number.isFinite(parsed) ? Math.max(1, parsed) : 1 })
                        }}
                        disabled={busy}
                        aria-label={`구성품 ${idx + 1} 단위수량`}
                        className="w-full rounded border px-2 py-1 text-right font-semibold tabular-nums text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-muted-foreground">SKU 힌트 (선택)</label>
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          value={row.skuHint}
                          onChange={(e) => updateRow(row.id, { skuHint: e.target.value })}
                          placeholder="매핑 시 추천 SKU"
                          disabled={busy}
                          className="w-full rounded border px-2 py-1 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (skuHelperRowId === row.id) {
                              setSkuHelperRowId(null)
                            } else {
                              setSkuHelperRowId(row.id)
                              setSkuSearchQuery(row.skuHint || row.componentName)
                              setSkuSearchResults([])
                              if (row.skuHint || row.componentName) {
                                void searchSkuHints(row.skuHint || row.componentName)
                              }
                            }
                          }}
                          disabled={busy}
                          className="shrink-0 rounded border bg-slate-50 px-1.5 py-1 text-[10px] hover:bg-muted"
                          title="사스 SKU 검색해서 힌트 채우기"
                        >
                          검색
                        </button>
                      </div>
                    </div>
                    <div className="text-right text-[11px] tabular-nums">
                      <div className="text-[10px] text-muted-foreground">예상 전개</div>
                      <div className="font-semibold text-indigo-800">
                        {Math.max(1, row.unitQuantity) * item.quantity}개
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      disabled={busy || rows.length <= 1}
                      className="rounded p-1 text-muted-foreground hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                      aria-label={`구성품 ${idx + 1} 삭제`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>

                  {/* Inline SKU Hint Finder */}
                  {skuHelperRowId === row.id && (
                    <div className="mt-2 rounded border bg-slate-50 p-2">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={skuSearchQuery}
                          onChange={(e) => setSkuSearchQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void searchSkuHints(skuSearchQuery)
                            }
                          }}
                          placeholder="사스 SKU 또는 상품명 검색"
                          className="flex-1 rounded border bg-white px-2 py-1 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => void searchSkuHints(skuSearchQuery)}
                          disabled={skuSearching}
                          className="rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground"
                        >
                          {skuSearching ? '검색 중...' : '검색'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSkuHelperRowId(null)}
                          className="rounded border bg-white px-2 py-1 text-[11px]"
                        >
                          닫기
                        </button>
                      </div>
                      {skuSearchResults.length > 0 && (
                        <div className="mt-1.5 max-h-32 divide-y overflow-y-auto rounded border bg-white text-[11px]">
                          {skuSearchResults.slice(0, 8).map((prod) => (
                            <button
                              key={`${prod.id}-${prod.internalSku}`}
                              type="button"
                              onClick={() => {
                                updateRow(row.id, {
                                  skuHint: prod.internalSku,
                                  componentName: row.componentName.trim() ? row.componentName : prod.name,
                                  optionText: row.optionText.trim() ? row.optionText : (prod.optionHint ?? prod.optionName ?? ''),
                                })
                                setSkuHelperRowId(null)
                              }}
                              className="flex w-full items-center justify-between gap-2 px-2 py-1 text-left hover:bg-blue-50"
                            >
                              <span className="truncate">
                                <strong className="font-mono">{prod.internalSku}</strong> · {prod.name}
                                {(prod.optionHint ?? prod.optionName) ? ` (${prod.optionHint ?? prod.optionName})` : ''}
                              </span>
                              <span className="shrink-0 text-[10px] text-blue-700">선택</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-muted-foreground">
                구성품 입력 후 반드시 &quot;분리 결과 미리보기&quot;를 눌러 전개 수량을 검증해야 확정할 수 있습니다.
              </span>
              <button
                type="button"
                onClick={() => void fetchPreview({ withComponents: true })}
                disabled={previewing || busy}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Eye className="size-3.5" />
                {previewing ? '미리보기 검증 중...' : '분리 결과 미리보기'}
              </button>
            </div>
          </div>

          {/* 3. 분리 결과 미리보기 (필수 검증 결과) */}
          {previewResult && (previewResult.previewRows.length > 0 || previewResult.validationErrors.length > 0) && (
            <div
              className={`space-y-2 rounded-lg border p-3 ${
                isPreviewUpToDate
                  ? 'border-emerald-300 bg-emerald-50/50'
                  : 'border-amber-300 bg-amber-50/50'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  {isPreviewUpToDate ? (
                    <>
                      <CheckCircle2 className="size-4 text-emerald-600" />
                      <span className="text-emerald-900">
                        3. 분리 결과 미리보기 검증 완료 (구성품 {previewResult.previewRows.length}건 · 총 {previewResult.totalExpandedQuantity}개)
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-4 text-amber-600" />
                      <span className="text-amber-900">
                        3. 미리보기 확인 필요 (입력이 변경되었거나 검증 오류가 있습니다)
                      </span>
                    </>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  원본 주문({item.productName} × {item.quantity})은 보존되고 아래 구성품 주문만 추가 생성됩니다.
                </span>
              </div>

              {previewResult.validationErrors.length > 0 && (
                <ul className="space-y-0.5 rounded border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
                  {previewResult.validationErrors.map((msg, idx) => (
                    <li key={idx}>• {msg}</li>
                  ))}
                </ul>
              )}

              {previewResult.previewRows.length > 0 && (
                <div className="overflow-hidden rounded border bg-white">
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b bg-muted/40 text-muted-foreground">
                      <tr>
                        <th className="w-12 px-2.5 py-1.5 font-medium">순번</th>
                        <th className="px-2.5 py-1.5 font-medium">분리 구성품명 / 옵션</th>
                        <th className="w-36 px-2.5 py-1.5 text-right font-medium">전개 계산</th>
                        <th className="w-24 px-2.5 py-1.5 text-right font-medium">분리 수량</th>
                        <th className="w-44 px-2.5 py-1.5 font-medium">SKU 힌트 / 기존 규칙</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {previewResult.previewRows.map((row) => (
                        <tr key={row.index}>
                          <td className="px-2.5 py-1.5 font-mono text-muted-foreground">#{row.index}</td>
                          <td className="px-2.5 py-1.5">
                            <div className="font-semibold text-foreground">{row.componentName}</div>
                            {row.optionText && (
                              <div className="text-[10px] text-muted-foreground">옵션: {row.optionText}</div>
                            )}
                            <div className="font-mono text-[10px] text-muted-foreground">
                              매핑키: {row.componentProductKey}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-muted-foreground">
                            단위 {row.unitQuantity} × {row.setQuantity}세트
                          </td>
                          <td className="px-2.5 py-1.5 text-right text-sm font-bold tabular-nums text-indigo-800">
                            {row.expandedQuantity}개
                          </td>
                          <td className="px-2.5 py-1.5 text-[10px]">
                            {row.existingRuleCode ? (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-medium text-emerald-800">
                                기존 규칙 재사용 가능 ({row.existingRuleCode})
                              </span>
                            ) : row.skuHint ? (
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono ${
                                  row.skuHintValid
                                    ? 'bg-blue-50 text-blue-800 ring-1 ring-blue-200'
                                    : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                                }`}
                              >
                                {row.skuHint} {row.skuHintValid ? `(${row.skuHintProductName ?? '확인됨'})` : '(미등록 힌트)'}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">분리 후 수동 매핑</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* 미확정 세트 보류 박스 */}
          {showHoldBox && !item.holdInfo && (
            <div className="space-y-2 rounded-lg border border-purple-200 bg-purple-50/60 p-3">
              <div className="font-semibold text-purple-950">미확정 세트 보류 처리</div>
              <p className="text-[11px] text-purple-900">
                세트 구성이 아직 확인되지 않았다면 추측하거나 단품으로 매핑하지 않고 보류 상태로 보관합니다.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={holdReason}
                  onChange={(e) => setHoldReason(e.target.value)}
                  placeholder="보류 사유 (예: 티포트 세트 구성 수량 확인 중)"
                  className="flex-1 rounded border bg-white px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleHoldUnconfirmed()}
                  disabled={busy}
                  className="rounded-md bg-purple-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-purple-800 disabled:opacity-50"
                >
                  {holding ? '보류 처리 중...' : '보류 확정'}
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/20 px-5 py-3 text-xs">
          <div>
            {!item.holdInfo && !previewResult?.order.isAlreadySplit && (
              <button
                type="button"
                onClick={() => setShowHoldBox((prev) => !prev)}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-md border border-purple-300 bg-purple-50 px-3 py-1.5 font-medium text-purple-800 hover:bg-purple-100 disabled:opacity-50"
              >
                <PauseCircle className="size-3.5" />
                미확정 세트로 보류
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="rounded-md border bg-white px-3.5 py-1.5 font-medium hover:bg-muted disabled:opacity-50"
            >
              취소
            </button>
            <button
              type="button"
              onClick={() => void handleCommit()}
              disabled={!isPreviewUpToDate || busy}
              className="rounded-md bg-emerald-600 px-4 py-1.5 font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {committing ? '세트 분리 확정 중...' : '세트 분리 확정 (원본 보존)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
