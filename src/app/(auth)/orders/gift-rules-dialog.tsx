'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { format } from 'date-fns'
import { toast } from 'sonner'
import { ExternalLink, Search, X } from 'lucide-react'

interface ProductSearchResult {
  id: string
  internalSku: string
  name: string
  optionName: string | null
  optionHint: string | null
  availableStock: number | null
}

interface GiftRule {
  id: string
  name: string
  marketplaceId: string | null
  conditionType: 'amount' | 'sku' | 'marketplaceProductCode'
  minAmount: string | null
  triggerSku: string | null
  conditions: GiftCondition[]
  giftSku: string
  giftQuantity: number
  isActive: boolean
  giftProductName: string | null
  giftOptionName: string | null
}

interface GiftRulesSummary {
  totalGiftOrders: number
  preShipmentGiftOrders: number
  shippedGiftOrders: number
  byRuleId: Record<string, { orderCount: number; totalGiftQuantity: number }>
  recentLogs: Array<{
    id: string
    orderId: string
    internalNo: string
    marketplaceId: string
    marketplaceOrderId: string
    action: string
    title: string
    description: string | null
    createdAt: string
  }>
}

interface GiftRulesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface GiftCondition {
  type: 'amount' | 'sku' | 'marketplaceProductCode'
  value: string
}

const MARKETPLACE_OPTIONS = [
  { value: '', label: '모든 쇼핑몰' },
  { value: 'coupang', label: '쿠팡' },
  { value: 'naver', label: '네이버' },
  { value: 'gmarket', label: 'G마켓' },
  { value: 'auction', label: '옥션' },
  { value: '11st', label: '11번가' },
  { value: 'cafe24', label: 'Cafe24' },
  { value: 'kakao-gift', label: '카카오선물하기' },
  { value: 'kakao-store', label: '카카오쇼핑하기' },
  { value: 'toss-shopping', label: '토스쇼핑' },
  { value: 'ohouse', label: '오늘의집' },
  { value: 'ownerclan', label: '오너클랜' },
]

export function GiftRulesDialog({ open, onOpenChange }: GiftRulesDialogProps) {
  const router = useRouter()
  const [activeTab, setActiveTab] = useState<'rules' | 'summary'>('rules')
  const [rules, setRules] = useState<GiftRule[]>([])
  const [summary, setSummary] = useState<GiftRulesSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [marketplaceId, setMarketplaceId] = useState('')
  const [conditions, setConditions] = useState<GiftCondition[]>([{ type: 'amount', value: '' }])
  const [giftSku, setGiftSku] = useState('')
  const [giftName, setGiftName] = useState('')
  const [giftQuantity, setGiftQuantity] = useState(1)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ProductSearchResult[]>([])
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!open) return
    setActiveTab('rules')
    void loadRules()
  }, [open])

  async function loadRules() {
    setLoading(true)
    try {
      const res = await fetch('/api/orders/gift-rules')
      if (!res.ok) throw new Error('사은품 규칙을 불러오지 못했습니다.')
      const data = await res.json() as { rules?: GiftRule[]; summary?: GiftRulesSummary }
      setRules(data.rules ?? [])
      setSummary(data.summary ?? null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '사은품 규칙 조회 실패')
    } finally {
      setLoading(false)
    }
  }

  async function searchProducts(value: string) {
    const q = value.trim()
    if (q.length < 1) {
      setResults([])
      return
    }
    const res = await fetch(`/api/products/search?q=${encodeURIComponent(q)}&mode=option`)
    if (!res.ok) return
    const data = await res.json() as { results: ProductSearchResult[] }
    setResults(data.results ?? [])
  }

  function handleSearch(value: string) {
    setQuery(value)
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => void searchProducts(value), 250)
  }

  function selectGift(product: ProductSearchResult) {
    setGiftSku(product.internalSku)
    setGiftName(`${product.name}${product.optionName ? ` / ${product.optionName}` : ''}`)
    setQuery('')
    setResults([])
  }

  async function handleSave() {
    if (!name.trim()) {
      toast.error('규칙명을 입력하세요.')
      return
    }
    const validConditions = conditions.filter((condition) => condition.value.trim())
    if (validConditions.length === 0) {
      toast.error('조건을 1개 이상 입력하세요.')
      return
    }
    if (validConditions.some((condition) => condition.type === 'amount' && Number(condition.value) <= 0)) {
      toast.error('상품금액 조건을 확인하세요.')
      return
    }
    if (!giftSku) {
      toast.error('사은품을 선택하세요.')
      return
    }

    setSaving(true)
    try {
      const res = await fetch('/api/orders/gift-rules', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          marketplaceId: marketplaceId || null,
          conditionType: validConditions[0].type,
          minAmount: validConditions.find((condition) => condition.type === 'amount')?.value ?? null,
          triggerSku: validConditions.find((condition) => condition.type === 'sku')?.value ?? null,
          conditions: validConditions,
          giftSku,
          giftQuantity,
        }),
      })
      const data = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) {
        toast.error(data.error ?? '저장 실패')
        return
      }
      toast.success('사은품 규칙 저장 완료')
      setName('')
      setConditions([{ type: 'amount', value: '' }])
      setGiftSku('')
      setGiftName('')
      setGiftQuantity(1)
      await loadRules()
    } finally {
      setSaving(false)
    }
  }

  function updateCondition(index: number, patch: Partial<GiftCondition>) {
    setConditions((current) => current.map((condition, idx) => (
      idx === index ? { ...condition, ...patch, value: patch.type && patch.type !== condition.type ? '' : patch.value ?? condition.value } : condition
    )))
  }

  function addCondition() {
    setConditions((current) => [...current, { type: 'amount', value: '' }])
  }

  function removeCondition(index: number) {
    setConditions((current) => current.length <= 1 ? current : current.filter((_, idx) => idx !== index))
  }

  function conditionLabel(condition: GiftCondition): ReactNode {
    if (condition.type === 'amount') return `상품금액 ${Number(condition.value).toLocaleString('ko-KR')}원 이상`
    if (condition.type === 'sku') return <>내부 품번 <span data-no-translate>{condition.value}</span></>
    return <>쇼핑몰 상품코드 <span data-no-translate>{condition.value}</span></>
  }

  function displayConditions(rule: GiftRule): GiftCondition[] {
    if (Array.isArray(rule.conditions) && rule.conditions.length > 0) return rule.conditions
    if (rule.conditionType === 'amount' && rule.minAmount) return [{ type: 'amount', value: rule.minAmount }]
    if (rule.conditionType === 'sku' && rule.triggerSku) return [{ type: 'sku', value: rule.triggerSku }]
    return []
  }

  async function handleDelete(id: string) {
    if (!window.confirm('이 사은품 규칙을 삭제하시겠습니까?')) return
    const res = await fetch(`/api/orders/gift-rules/${id}`, { method: 'DELETE' })
    if (!res.ok) {
      toast.error('삭제 실패')
      return
    }
    toast.success('삭제 완료')
    await loadRules()
  }

  function goToGiftOrders() {
    onOpenChange(false)
    router.push('/orders?tab=all&datePreset=all&hasGift=true')
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[90vh] w-full max-w-4xl overflow-hidden rounded-lg bg-white shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold">사은품 설정</h2>
            <div className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab('rules')}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'rules'
                    ? 'bg-white text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                규칙 관리
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('summary')}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'summary'
                    ? 'bg-white text-rose-700 shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                적용 현황 · 이력
                {summary && summary.totalGiftOrders > 0 ? ` (${summary.totalGiftOrders})` : ''}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goToGiftOrders}
              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              사은품 포함 주문 보기
            </button>
            <button type="button" onClick={() => onOpenChange(false)} className="rounded p-1 hover:bg-muted" aria-label="닫기">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {activeTab === 'rules' ? (
          <div className="grid max-h-[calc(90vh-56px)] grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-[360px_1fr]">
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="col-span-2 text-xs font-medium text-muted-foreground">
                  규칙명
                  <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-md border px-3 py-1.5 text-sm" />
                </label>
                <label className="text-xs font-medium text-muted-foreground">
                  쇼핑몰
                  <select value={marketplaceId} onChange={(e) => setMarketplaceId(e.target.value)} className="mt-1 w-full rounded-md border px-3 py-1.5 text-sm">
                    {MARKETPLACE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium text-muted-foreground">조건 (모두 만족)</div>
                  <button type="button" onClick={addCondition} className="rounded-md border px-2 py-1 text-xs hover:bg-muted">
                    조건 추가
                  </button>
                </div>
                {conditions.map((condition, index) => (
                  <div key={index} className="grid grid-cols-[130px_1fr_auto] gap-1">
                    <select
                      value={condition.type}
                      onChange={(e) => updateCondition(index, { type: e.target.value as GiftCondition['type'] })}
                      className="rounded-md border px-2 py-1.5 text-xs"
                    >
                      <option value="amount">상품금액 이상</option>
                      <option value="sku">내부 품번코드</option>
                      <option value="marketplaceProductCode">쇼핑몰 상품코드</option>
                    </select>
                    <input
                      type={condition.type === 'amount' ? 'number' : 'text'}
                      min={condition.type === 'amount' ? 0 : undefined}
                      value={condition.value}
                      onChange={(e) => updateCondition(index, { value: e.target.value })}
                      className="rounded-md border px-2 py-1.5 text-xs"
                      placeholder={
                        condition.type === 'amount'
                          ? '배송비 제외 금액'
                          : condition.type === 'sku'
                            ? '예: 111700'
                            : '예: 123'
                      }
                    />
                    <button
                      type="button"
                      onClick={() => removeCondition(index)}
                      disabled={conditions.length <= 1}
                      className="rounded-md border px-2 py-1.5 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      삭제
                    </button>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-muted-foreground">
                  사은품 검색
                  <div className="mt-1 flex items-center gap-1">
                    <input value={query} onChange={(e) => handleSearch(e.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" placeholder="SKU 또는 상품명" />
                    <button type="button" onClick={() => void searchProducts(query)} className="rounded-md border px-2.5 py-1.5 hover:bg-muted">
                      <Search className="h-4 w-4" />
                    </button>
                  </div>
                </label>
                {results.length > 0 && (
                  <div className="max-h-36 overflow-y-auto rounded-md border">
                    {results.map((product) => (
                      <button key={product.internalSku} type="button" onClick={() => selectGift(product)} className="block w-full border-b px-3 py-2 text-left text-xs hover:bg-muted">
                        <div data-no-translate className="font-medium">{product.name}</div>
                        <div className="text-muted-foreground">
                          <span data-no-translate>{product.internalSku}</span>{product.optionName && <> · <span data-no-translate>{product.optionName}</span></>} · 재고 {product.availableStock ?? '-'}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
                {giftSku && (
                  <div className="rounded-md bg-muted px-3 py-2 text-xs">
                    <div data-no-translate className="font-medium">{giftName || giftSku}</div>
                    <div data-no-translate className="font-mono text-muted-foreground">{giftSku}</div>
                  </div>
                )}
              </div>

              <label className="block text-xs font-medium text-muted-foreground">
                사은품 수량
                <input type="number" min={1} value={giftQuantity} onChange={(e) => setGiftQuantity(Math.max(1, Number(e.target.value) || 1))} className="mt-1 w-full rounded-md border px-3 py-1.5 text-sm" />
              </label>

              <button type="button" onClick={() => void handleSave()} disabled={saving} className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
                {saving ? '저장 중...' : '규칙 저장'}
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-semibold">등록된 규칙</div>
              {loading && <div className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground">불러오는 중...</div>}
              {!loading && rules.length === 0 && <div className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground">등록된 사은품 규칙이 없습니다.</div>}
              {rules.map((rule) => {
                const ruleStats = summary?.byRuleId[rule.id]
                return (
                  <div key={rule.id} className="rounded-md border px-3 py-2 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{rule.name}</span>
                          {ruleStats && ruleStats.orderCount > 0 && (
                            <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                              적용 주문 {ruleStats.orderCount}건
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {rule.marketplaceId ?? '모든 쇼핑몰'} · {displayConditions(rule).map((condition, index) => (
                            <span key={`${condition.type}-${condition.value}-${index}`}>
                              {index > 0 && ' + '}
                              {conditionLabel(condition)}
                            </span>
                          ))}
                        </div>
                        <div className="mt-1 text-xs">
                          사은품: <span data-no-translate>{rule.giftProductName ?? rule.giftSku}</span>{rule.giftOptionName && <> / <span data-no-translate>{rule.giftOptionName}</span></>} × {rule.giftQuantity}
                        </div>
                      </div>
                      <button type="button" onClick={() => void handleDelete(rule.id)} className="rounded-md border px-2 py-1 text-xs text-red-600 hover:bg-red-50">
                        삭제
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="max-h-[calc(90vh-56px)] space-y-4 overflow-y-auto p-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-rose-200 bg-rose-50/50 p-3">
                <div className="text-xs text-rose-700">현재 사은품 포함 주문</div>
                <div className="mt-1 text-xl font-bold text-rose-900">
                  {(summary?.totalGiftOrders ?? 0).toLocaleString('ko-KR')}건
                </div>
              </div>
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">출고 전 (삭제 가능)</div>
                <div className="mt-1 text-xl font-bold">
                  {(summary?.preShipmentGiftOrders ?? 0).toLocaleString('ko-KR')}건
                </div>
              </div>
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">출고 완료 이후</div>
                <div className="mt-1 text-xl font-bold">
                  {(summary?.shippedGiftOrders ?? 0).toLocaleString('ko-KR')}건
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-semibold">규칙별 적용 현황</div>
              {rules.length === 0 ? (
                <div className="rounded-md border px-3 py-4 text-center text-xs text-muted-foreground">
                  등록된 사은품 규칙이 없습니다.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {rules.map((rule) => {
                    const stats = summary?.byRuleId[rule.id]
                    return (
                      <div key={rule.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                        <div className="min-w-0">
                          <div className="truncate font-medium">{rule.name}</div>
                          <div className="truncate text-muted-foreground">
                            <span data-no-translate>{rule.giftProductName ?? rule.giftSku}</span> × {rule.giftQuantity}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-semibold text-rose-700">{stats?.orderCount ?? 0}건</div>
                          <div className="text-[10px] text-muted-foreground">수량 {stats?.totalGiftQuantity ?? 0}개</div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold">최근 사은품 적용 · 삭제 이력</div>
                <button
                  type="button"
                  onClick={goToGiftOrders}
                  className="text-xs font-medium text-rose-700 hover:underline"
                >
                  주문 목록에서 사은품 필터로 보기 →
                </button>
              </div>
              {!summary || summary.recentLogs.length === 0 ? (
                <div className="rounded-md border px-3 py-6 text-center text-xs text-muted-foreground">
                  최근 사은품 변경 이력이 없습니다.
                </div>
              ) : (
                <ul className="divide-y rounded-md border text-xs">
                  {summary.recentLogs.map((log) => {
                    const isRemoved = log.action === 'gift.removed'
                    return (
                      <li key={log.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                isRemoved
                                  ? 'border-slate-300 bg-slate-100 text-slate-700'
                                  : 'border-rose-300 bg-rose-100 text-rose-800'
                              }`}
                            >
                              {isRemoved ? '사은품 삭제' : '사은품 적용'}
                            </span>
                            <span className="font-mono font-medium">{log.marketplaceOrderId}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">#{log.internalNo}</span>
                          </div>
                          {log.description && (
                            <p className="mt-0.5 truncate text-muted-foreground">{log.description}</p>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {format(new Date(log.createdAt), 'yyyy-MM-dd HH:mm')}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
