'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type {
  InboundReprintQueueView,
  ReprintQueueEntryView,
} from '@/lib/shipping/inbound-reprint-queue'
import type {
  InboundUnloadingPicklistSummary,
  UnloadingPicklistSkuRow,
} from '@/lib/shipping/inbound-unloading-picklist'

interface InboundReprintQueueTabProps {
  initialDate?: string
  onTodayCountChange?: (count: number) => void
}

interface InboundReprintQueueResponse extends InboundReprintQueueView {
  unloadingPicklist?: UnloadingPicklistSkuRow[]
  unloadingPicklistSummary?: InboundUnloadingPicklistSummary
  unloadingPicklistShareText?: string
  unloadingPicklistFilename?: string
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch {
    return false
  }
}

function formatKstDateTime(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d)
}

function getKstToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026'
  const m = parts.find((p) => p.type === 'month')?.value ?? '01'
  const d = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${y}-${m}-${d}`
}

export function InboundReprintQueueTab({
  initialDate,
  onTodayCountChange,
}: InboundReprintQueueTabProps) {
  const [targetDate, setTargetDate] = useState(() => initialDate || getKstToday())
  const [selectedScheduleKey, setSelectedScheduleKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<InboundReprintQueueResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState(false)
  const [picklistExporting, setPicklistExporting] = useState(false)
  const [sharingPicklist, setSharingPicklist] = useState(false)
  const [lastSharedText, setLastSharedText] = useState<string | null>(null)
  const [transitioning, setTransitioning] = useState(false)
  const [subTab, setSubTab] = useState<
    'today' | 'future' | 'unscheduled' | 'cancelled' | 'reprinted' | 'cancel_approval'
  >('today')

  // Manual inbound schedule form
  const [showScheduleForm, setShowScheduleForm] = useState(false)
  const [schedTitle, setSchedTitle] = useState('')
  const [schedDate, setSchedDate] = useState(() => initialDate || getKstToday())
  const [schedSku, setSchedSku] = useState('')
  const [schedProductName, setSchedProductName] = useState('')
  const [schedQty, setSchedQty] = useState('10')
  const [schedBoxNo, setSchedBoxNo] = useState('')
  const [schedLocation, setSchedLocation] = useState('')
  const [schedSubmitting, setSchedSubmitting] = useState(false)

  const loadQueue = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const sp = new URLSearchParams()
      if (targetDate) sp.set('date', targetDate)
      if (selectedScheduleKey) sp.set('scheduleKey', selectedScheduleKey)
      sp.set('includePicklist', 'true')
      const res = await fetch(`/api/bot/shipping/reprint-queue?${sp.toString()}`, {
        method: 'GET',
        cache: 'no-store',
      })
      const json = (await res.json()) as InboundReprintQueueResponse & { error?: string }
      if (!res.ok) {
        setError(json.error || '재출력 대기열을 불러오지 못했습니다.')
        return
      }
      setData(json)
      onTodayCountChange?.(json.counts.todayMatched)
      setSelectedIds(new Set(json.todayMatched.map((item) => item.id)))
    } catch {
      setError('재출력 대기열 조회 중 네트워크 오류가 발생했습니다.')
    } finally {
      setLoading(false)
    }
  }, [targetDate, selectedScheduleKey, onTodayCountChange])

  useEffect(() => {
    void loadQueue()
  }, [loadQueue])

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllToday = () => {
    if (!data) return
    const allIds = data.todayMatched.map((i) => i.id)
    const allSelected = allIds.length > 0 && allIds.every((id) => selectedIds.has(id))
    setSelectedIds(allSelected ? new Set() : new Set(allIds))
  }

  const handlePicklistXlsxDownload = async () => {
    setPicklistExporting(true)
    setError(null)
    setActionMessage(null)
    try {
      const sp = new URLSearchParams()
      if (targetDate) sp.set('date', targetDate)
      if (selectedScheduleKey) sp.set('scheduleKey', selectedScheduleKey)
      const res = await fetch(`/api/shipping/reprint-queue/picklist?${sp.toString()}`, {
        method: 'GET',
        cache: 'no-store',
      })
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null
        const msg = errJson?.error || '하차 즉시 분리 피킹표 생성에 실패했습니다.'
        setError(msg)
        toast.error(msg)
        return
      }
      const blob = await res.blob()
      const compactDate = (targetDate || getKstToday()).replace(/-/g, '')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `하차즉시분리_피킹표_${compactDate}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)

      const skuCount = res.headers.get('X-Picklist-Sku-Count') ?? '0'
      const separateQty = res.headers.get('X-Picklist-Separate-Qty') ?? '0'
      const orderCount = res.headers.get('X-Picklist-Order-Count') ?? '0'
      const msg = `하차 즉시 분리 피킹표(.xlsx) 다운로드 완료 (${skuCount}종 · 총 ${separateQty}개 분리 → ${orderCount}송장 선출고 · PII 0건)`
      setActionMessage(msg)
      toast.success(msg)
    } catch {
      const msg = '하차 즉시 분리 피킹표 다운로드 중 오류가 발생했습니다.'
      setError(msg)
      toast.error(msg)
    } finally {
      setPicklistExporting(false)
    }
  }

  const handleSharePicklistToPickle = async () => {
    setSharingPicklist(true)
    setError(null)
    setActionMessage(null)
    try {
      const res = await fetch('/api/shipping/reprint-queue/share-picklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: targetDate || undefined,
          scheduleKey: selectedScheduleKey || undefined,
        }),
      })
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        shareText?: string
        webhookConfigured?: boolean
        webhookSent?: boolean
        summary?: InboundUnloadingPicklistSummary
      } | null
      if (!res.ok || !json?.ok || !json.shareText) {
        const msg = json?.error || '피클 공유 요약 생성에 실패했습니다.'
        setError(msg)
        toast.error(msg)
        return
      }

      setLastSharedText(json.shareText)
      const copied = await copyTextToClipboard(json.shareText)
      const webhookStatusText = json.webhookSent
        ? '오카·피클 자동공유 웹훅 전송 완료'
        : json.webhookConfigured
          ? '클립보드 준비 완료 (웹훅 응답 대기)'
          : '클립보드 바로 붙여넣기 가능'
      const msg = copied
        ? `피클 공유 요약이 클립보드에 복사되었습니다! (${webhookStatusText})`
        : `피클 공유 요약이 생성되었습니다. 아래 요약 텍스트를 복사해 붙여넣으세요. (${webhookStatusText})`
      setActionMessage(msg)
      toast.success(msg)
    } catch {
      const msg = '피클 원클릭 공유 요청 중 네트워크 오류가 발생했습니다.'
      setError(msg)
      toast.error(msg)
    } finally {
      setSharingPicklist(false)
    }
  }

  const handleCjReprintDownload = async () => {
    const queueIds = Array.from(selectedIds)
    if (queueIds.length === 0) {
      setError('CJ 재출력 엑셀을 다운로드할 주문을 1건 이상 선택해주세요.')
      return
    }
    setExporting(true)
    setError(null)
    setActionMessage(null)
    try {
      const res = await fetch('/api/shipping/reprint-queue/cj-export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ queueIds }),
      })
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null
        setError(errJson?.error || 'CJ 재출력 엑셀 생성에 실패했습니다.')
        return
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `cj-inbound-reprint-${targetDate}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      const includedOrders = res.headers.get('X-Reprint-Included-Orders') ?? '0'
      const externalRows = res.headers.get('X-Reprint-External-Rows') ?? '0'
      setActionMessage(
        `CJ 재출력용 엑셀 다운로드 완료 (SaaS 발주서 ${includedOrders}건 · 사방넷 외부 ${externalRows}건 — 전산 현재고 0 무관 정상 생성)`,
      )
    } catch {
      setError('CJ 재출력 엑셀 다운로드 중 오류가 발생했습니다.')
    } finally {
      setExporting(false)
    }
  }

  const handleMarkReadyForReprint = async () => {
    const queueIds = Array.from(selectedIds)
    if (queueIds.length === 0) {
      setError('새 송장 발번 대상으로 전환할 주문을 선택해주세요.')
      return
    }
    setTransitioning(true)
    setError(null)
    setActionMessage(null)
    try {
      const res = await fetch('/api/shipping/reprint-queue/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mark_ready_for_reprint', queueIds }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        updatedQueueCount?: number
        restoredOrderCount?: number
        skippedCancelledCount?: number
        error?: string
      }
      if (!res.ok || !json.ok) {
        setError(json.error || '새 송장 발번 대상 전환에 실패했습니다.')
        return
      }
      setActionMessage(
        `선택 ${json.updatedQueueCount ?? 0}건을 새 송장 발번 대기(ready_for_reprint)로 전환했습니다. (SaaS 주문 출고대기 복원 ${json.restoredOrderCount ?? 0}건 · 새 송장 업로드 시 자동 완료)`,
      )
      await loadQueue()
    } catch {
      setError('전환 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setTransitioning(false)
    }
  }

  const handleManualScheduleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!schedSku.trim() && !schedProductName.trim()) {
      setError('품목 SKU 또는 상품명을 입력해주세요.')
      return
    }
    setSchedSubmitting(true)
    setError(null)
    setActionMessage(null)
    try {
      const qty = Math.max(1, Number.parseInt(schedQty, 10) || 1)
      const res = await fetch('/api/bot/shipping/inbound-schedules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduleKey: `manual-${schedDate.replace(/-/g, '')}-${Date.now()}`,
          title: schedTitle.trim() || `${schedDate} 수동 입고리스트`,
          expectedDate: schedDate,
          source: 'manual',
          status: 'scheduled',
          items: [
            {
              sku: schedSku.trim() || undefined,
              productName: schedProductName.trim() || schedSku.trim(),
              expectedQty: qty,
              boxNo: schedBoxNo.trim() || undefined,
              location: schedLocation.trim() || undefined,
            },
          ],
        }),
      })
      const json = (await res.json()) as { ok?: boolean; error?: string; title?: string }
      if (!res.ok || !json.ok) {
        setError(json.error || '입고리스트 등록에 실패했습니다.')
        return
      }
      setActionMessage(`입고리스트 "${json.title}"가 등록되었습니다. 즉시 선입선출(FIFO) 매칭을 갱신했습니다.`)
      setSchedSku('')
      setSchedProductName('')
      setSchedQty('10')
      setSchedBoxNo('')
      setSchedLocation('')
      setShowScheduleForm(false)
      setTargetDate(schedDate)
      await loadQueue()
    } catch {
      setError('입고리스트 등록 중 네트워크 오류가 발생했습니다.')
    } finally {
      setSchedSubmitting(false)
    }
  }

  const renderRowsTable = (
    rows: ReprintQueueEntryView[],
    options: { selectable?: boolean; emptyText: string },
  ) => {
    if (rows.length === 0) {
      return (
        <div className="rounded-xl border border-white/10 bg-white/5 py-10 text-center text-sm text-white/60">
          {options.emptyText}
        </div>
      )
    }

    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-white/15 text-xs text-white/60">
            <tr>
              {options.selectable && (
                <th className="w-10 px-3 py-2.5">
                  <input
                    type="checkbox"
                    aria-label="당일 입고 매칭 전체 선택"
                    checked={
                      rows.length > 0 && rows.every((r) => selectedIds.has(r.id))
                    }
                    onChange={toggleSelectAllToday}
                    className="h-4 w-4 accent-emerald-400"
                  />
                </th>
              )}
              <th className="px-3 py-2.5">FIFO / 상태</th>
              <th className="px-3 py-2.5">판매처 · 주문번호</th>
              <th className="px-3 py-2.5">폐기 구송장</th>
              <th className="px-3 py-2.5">품목 · SKU · 수량</th>
              <th className="px-3 py-2.5">입고 배정 · 출처</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {rows.map((row) => (
              <tr key={row.id} className="align-top hover:bg-white/5">
                {options.selectable && (
                  <td className="px-3 py-3">
                    <input
                      type="checkbox"
                      aria-label={`${row.marketplaceOrderId} 선택`}
                      checked={selectedIds.has(row.id)}
                      onChange={() => toggleSelect(row.id)}
                      className="h-4 w-4 accent-emerald-400"
                    />
                  </td>
                )}
                <td className="whitespace-nowrap px-3 py-3 text-xs">
                  <div className="flex flex-col gap-1">
                    {row.fifoRank !== null && (
                      <span className="inline-flex w-fit rounded bg-white/15 px-2 py-0.5 font-mono font-bold text-white">
                        #{row.fifoRank}
                      </span>
                    )}
                    <span
                      className={`inline-flex w-fit rounded-full px-2 py-0.5 font-bold ${
                        row.bucket === 'today_matched'
                          ? row.status === 'ready_for_reprint'
                            ? 'bg-sky-400 text-slate-950'
                            : 'bg-emerald-400 text-slate-950'
                          : row.bucket === 'future_or_overflow'
                            ? 'bg-amber-300 text-slate-950'
                            : row.bucket === 'cancelled_excluded'
                              ? 'bg-red-500 text-white'
                              : row.bucket === 'reprinted'
                                ? 'bg-indigo-400 text-slate-950'
                                : 'bg-white/20 text-white'
                      }`}
                    >
                      {row.bucket === 'today_matched'
                        ? row.status === 'ready_for_reprint'
                          ? '발번대기'
                          : '당일 입고 배정 가능'
                        : row.bucket === 'future_or_overflow'
                          ? '초과 / 추후입고'
                          : row.bucket === 'cancelled_excluded'
                            ? '대기 중 취소 제외'
                            : row.bucket === 'reprinted'
                              ? '재출력 완료'
                              : '입고일정 미확인'}
                    </span>
                    <span className="text-[11px] text-white/55">
                      주문 {formatKstDateTime(row.orderedAt)}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-3 text-xs">
                  <div className="font-semibold text-white">{row.marketplaceName}</div>
                  <div className="font-mono text-white/80">{row.marketplaceOrderId}</div>
                  {row.recipientName && (
                    <div className="text-white/60">{row.recipientName}</div>
                  )}
                  {row.isExternalOnly && (
                    <span className="mt-1 inline-flex rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 ring-1 ring-amber-300/40">
                      외부(사방넷) 주문 — 원주문 수집 또는 사방넷 재출력 대상
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-3 font-mono text-xs text-white/80">
                  <div>{row.discardedTrackingNumber}</div>
                  {row.newTrackingNumber && (
                    <div className="mt-1 font-bold text-emerald-300">
                      → {row.newTrackingNumber}
                    </div>
                  )}
                  <div className="mt-0.5 font-sans text-[11px] text-white/50">
                    폐기 {formatKstDateTime(row.recalledAt)}
                  </div>
                </td>
                <td className="px-3 py-3 text-xs">
                  <ul className="space-y-1">
                    {row.items.map((it, idx) => (
                      <li key={`${row.id}-it-${idx}`} className="flex flex-wrap items-center gap-1.5">
                        {it.sku && (
                          <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-sky-200">
                            {it.sku}
                          </span>
                        )}
                        <span data-no-translate className="font-medium text-white">
                          {it.productName}
                        </span>
                        {it.optionName && (
                          <span className="text-white/65">({it.optionName})</span>
                        )}
                        <span className="font-mono font-bold text-yellow-200">
                          ×{it.quantity}
                        </span>
                        <span className="text-[10px] text-white/50">
                          (전산재고 {it.currentInventoryStock})
                        </span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="px-3 py-3 text-xs">
                  <div className="font-semibold text-white">{row.allocationSummary}</div>
                  {row.matchedSources.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {row.matchedSources.map((src) => (
                        <span
                          key={src}
                          className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200 ring-1 ring-emerald-300/40"
                        >
                          {src}
                        </span>
                      ))}
                    </div>
                  )}
                  {row.nextExpectedDate && row.bucket !== 'today_matched' && (
                    <div className="mt-1 text-[11px] text-amber-200">
                      예상 입고일: {row.nextExpectedDate}
                      {row.nextScheduleTitle ? ` · ${row.nextScheduleTitle}` : ''}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <div
      className="flex flex-1 flex-col gap-5 px-6 py-5 text-white"
      onClick={(e) => e.stopPropagation()}
      data-testid="inbound-reprint-queue-tab"
    >
      {/* Top Filter & Schedule Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300/30 bg-slate-950/60 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-sm font-extrabold text-emerald-200">
              전산 재고 반영 전 입고리스트 기반 선입선출(FIFO) 재출력 대기열
            </div>
            <div className="text-xs text-white/65">
              전산 현재고가 0이어도 다우오피스 입고리스트·무역탭 입고예정 수량으로 즉시 CJ 재출력 엑셀을 생성합니다.
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5">
            <span className="text-white/70">기준 입고일</span>
            <input
              type="date"
              value={targetDate}
              onChange={(e) => {
                setTargetDate(e.target.value)
                setSelectedScheduleKey('')
              }}
              className="rounded-md border border-white/20 bg-slate-900 px-2.5 py-1.5 font-mono text-white"
            />
          </label>
          {data && data.schedules.length > 0 && (
            <select
              aria-label="입고 항차 선택"
              value={selectedScheduleKey}
              onChange={(e) => setSelectedScheduleKey(e.target.value)}
              className="rounded-md border border-white/20 bg-slate-900 px-2.5 py-1.5 text-white"
            >
              <option value="">기준일 전체 입고항차 통합</option>
              {data.schedules.map((s) => (
                <option key={s.scheduleKey} value={s.scheduleKey}>
                  [{s.expectedDate}] {s.title} ({s.sourceLabel} · {s.totalQty}개)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowScheduleForm((prev) => !prev)}
            className="rounded-md border border-emerald-300/50 bg-emerald-500/20 px-3 py-1.5 font-bold text-emerald-100 hover:bg-emerald-500/30"
          >
            {showScheduleForm ? '입고 등록 닫기' : '+ 입고리스트 수동 등록'}
          </button>
          <button
            type="button"
            onClick={() => void loadQueue()}
            disabled={loading}
            className="rounded-md bg-white/15 px-3 py-1.5 font-semibold text-white hover:bg-white/25 disabled:opacity-50"
          >
            {loading ? '조회 중...' : '새로고침'}
          </button>
        </div>
      </div>

      {/* Manual Schedule Quick Form */}
      {showScheduleForm && (
        <form
          onSubmit={handleManualScheduleSubmit}
          className="grid grid-cols-1 gap-3 rounded-xl border border-emerald-300/40 bg-emerald-950/60 p-4 text-xs sm:grid-cols-2 lg:grid-cols-8"
        >
          <label className="space-y-1">
            <span className="text-white/75">입고예정일 *</span>
            <input
              type="date"
              required
              value={schedDate}
              onChange={(e) => setSchedDate(e.target.value)}
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 font-mono text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-white/75">항차/리스트 제목</span>
            <input
              type="text"
              value={schedTitle}
              onChange={(e) => setSchedTitle(e.target.value)}
              placeholder="예: 12/31 위해 입고"
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-white/75">SKU / 품목코드</span>
            <input
              type="text"
              value={schedSku}
              onChange={(e) => setSchedSku(e.target.value)}
              placeholder="예: 112001-0001"
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 font-mono text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-white/75">상품명</span>
            <input
              type="text"
              value={schedProductName}
              onChange={(e) => setSchedProductName(e.target.value)}
              placeholder="예: 리켄 수전 노즐"
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-white/75">입고수량 *</span>
            <input
              type="number"
              min={1}
              required
              value={schedQty}
              onChange={(e) => setSchedQty(e.target.value)}
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 font-mono text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-white/75">입고박스 번호</span>
            <input
              type="text"
              value={schedBoxNo}
              onChange={(e) => setSchedBoxNo(e.target.value)}
              placeholder="예: #285"
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 font-mono text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-white/75">창고 피킹위치</span>
            <input
              type="text"
              value={schedLocation}
              onChange={(e) => setSchedLocation(e.target.value)}
              placeholder="예: (F2-U-1-6-5)"
              className="w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 font-mono text-white"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={schedSubmitting}
              className="w-full rounded bg-emerald-400 px-3 py-1.5 font-extrabold text-slate-950 hover:bg-emerald-300 disabled:opacity-50"
            >
              {schedSubmitting ? '저장 중...' : '입고수량 반영'}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-300/60 bg-red-900/70 px-4 py-3 text-sm font-semibold text-red-100">
          {error}
        </div>
      )}
      {actionMessage && (
        <div className="rounded-xl border border-emerald-300/60 bg-emerald-900/70 px-4 py-3 text-sm font-semibold text-emerald-100">
          <div>{actionMessage}</div>
          {lastSharedText && (
            <pre
              data-testid="pickle-share-preview"
              className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-2.5 font-mono text-xs font-normal text-emerald-50"
            >
              {lastSharedText}
            </pre>
          )}
        </div>
      )}

      {/* KPI Cards */}
      {data && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <button
            type="button"
            onClick={() => setSubTab('today')}
            className={`rounded-xl border p-3 text-left transition ${
              subTab === 'today'
                ? 'border-emerald-300 bg-emerald-900/60 ring-2 ring-emerald-300/50'
                : 'border-white/15 bg-slate-950/50 hover:bg-white/5'
            }`}
          >
            <div className="text-[11px] text-emerald-200">당일 입고 즉시 재출력</div>
            <div className="mt-1 text-2xl font-black tabular-nums text-emerald-300">
              {data.counts.todayMatched}건
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('future')}
            className={`rounded-xl border p-3 text-left transition ${
              subTab === 'future'
                ? 'border-amber-300 bg-amber-900/50 ring-2 ring-amber-300/50'
                : 'border-white/15 bg-slate-950/50 hover:bg-white/5'
            }`}
          >
            <div className="text-[11px] text-amber-200">수량 초과 / 추후 입고</div>
            <div className="mt-1 text-2xl font-black tabular-nums text-amber-300">
              {data.counts.futureOrOverflow}건
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('unscheduled')}
            className={`rounded-xl border p-3 text-left transition ${
              subTab === 'unscheduled'
                ? 'border-white/60 bg-white/15'
                : 'border-white/15 bg-slate-950/50 hover:bg-white/5'
            }`}
          >
            <div className="text-[11px] text-white/70">입고일정 미확인</div>
            <div className="mt-1 text-2xl font-black tabular-nums text-white">
              {data.counts.unscheduled}건
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('cancelled')}
            className={`rounded-xl border p-3 text-left transition ${
              subTab === 'cancelled'
                ? 'border-red-300 bg-red-900/50'
                : 'border-white/15 bg-slate-950/50 hover:bg-white/5'
            }`}
          >
            <div className="text-[11px] text-red-200">대기 중 취소 자동 제외</div>
            <div className="mt-1 text-2xl font-black tabular-nums text-red-300">
              {data.counts.cancelledExcluded}건
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('reprinted')}
            className={`rounded-xl border p-3 text-left transition ${
              subTab === 'reprinted'
                ? 'border-sky-300 bg-sky-900/50'
                : 'border-white/15 bg-slate-950/50 hover:bg-white/5'
            }`}
          >
            <div className="text-[11px] text-sky-200">재출력 완료</div>
            <div className="mt-1 text-2xl font-black tabular-nums text-sky-300">
              {data.counts.reprinted}건
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('cancel_approval')}
            className={`rounded-xl border p-3 text-left transition ${
              subTab === 'cancel_approval'
                ? 'border-purple-300 bg-purple-900/50'
                : 'border-white/15 bg-slate-950/50 hover:bg-white/5'
            }`}
          >
            <div className="text-[11px] text-purple-200">취소승인 가능 회수송장</div>
            <div className="mt-1 text-2xl font-black tabular-nums text-purple-200">
              {data.counts.cancelApprovalReady}건
            </div>
          </button>
        </div>
      )}

      {/* Truck Unloading Immediate Separation Picklist Summary Card */}
      {data && data.unloadingPicklist && data.unloadingPicklist.length > 0 && subTab === 'today' && (
        <div
          data-testid="unloading-picklist-summary-card"
          className="rounded-2xl border-2 border-amber-300/60 bg-amber-950/35 p-4 shadow-lg"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-amber-200">
                🚚 트럭 하차 즉시 분리 요약 표 (입고박스 #번호 · 분리수량 · 적치잔여)
              </h3>
              <p className="text-xs text-amber-100/80">
                창고 선반 적치 전에 아래{' '}
                <strong className="text-white">
                  {data.unloadingPicklistSummary?.skuCount ?? data.unloadingPicklist.length}종{' '}
                  {data.unloadingPicklistSummary?.totalSeparateQty ?? 0}개
                </strong>
                만 먼저 분리하면 미발송{' '}
                <strong className="text-emerald-300">
                  {data.unloadingPicklistSummary?.shippableOrderCount ?? 0}송장
                </strong>
                을 오늘 바로 선출고할 수 있습니다. (개인정보 PII 0건)
              </p>
            </div>
            {(data.unloadingPicklistSummary?.cancelBlockedMatchingTodayCount ?? 0) > 0 && (
              <span className="rounded-full border border-red-300/70 bg-red-600/80 px-2.5 py-1 text-xs font-extrabold text-white">
                취소 출고금지 주의 {data.unloadingPicklistSummary?.cancelBlockedMatchingTodayCount}건 제외됨
              </span>
            )}
          </div>
          <div className="overflow-x-auto rounded-xl border border-white/15 bg-slate-950/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/15 bg-black/30 text-white/70">
                <tr>
                  <th className="px-3 py-2 text-center">순위</th>
                  <th className="px-3 py-2">입고박스 #번호</th>
                  <th className="px-3 py-2">창고 피킹위치</th>
                  <th className="px-3 py-2">SKU</th>
                  <th className="px-3 py-2">상품명 / 옵션</th>
                  <th className="px-3 py-2 text-right">금일입고</th>
                  <th className="px-3 py-2 text-right text-emerald-300">하차 분리</th>
                  <th className="px-3 py-2 text-right">적치 잔여</th>
                  <th className="px-3 py-2 text-right">송장수</th>
                  <th className="px-3 py-2 text-center">수급</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {data.unloadingPicklist.map((row) => (
                  <tr key={`pick-${row.rank}-${row.sku}`} className="hover:bg-white/5">
                    <td className="px-3 py-2 text-center font-mono text-white/70">{row.rank}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className="inline-flex rounded bg-amber-400/20 px-2 py-0.5 font-mono font-extrabold text-amber-200 ring-1 ring-amber-300/50">
                        {row.boxNo ?? '미확인'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-white/80">
                      {row.location ?? '-'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-sky-200">
                      {row.sku}
                    </td>
                    <td className="px-3 py-2 text-white">
                      <span data-no-translate className="font-semibold">
                        {row.productDisplayName}
                      </span>
                      {row.hasCompanionNormalItems && (
                        <span className="ml-1.5 rounded bg-sky-500/25 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
                          합포장 동반정상
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-white/80">
                      {row.inboundQty.toLocaleString('ko-KR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-black tabular-nums text-emerald-300">
                      {row.separateQty.toLocaleString('ko-KR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-white/80">
                      {row.remainingPutawayQty.toLocaleString('ko-KR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-white">
                      {row.invoiceCount}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                          row.supplyStatus === '충족'
                            ? 'bg-emerald-500/25 text-emerald-200'
                            : 'bg-red-500/30 text-red-100'
                        }`}
                      >
                        {row.supplyStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
              {data.unloadingPicklistSummary && (
                <tfoot className="border-t border-white/20 bg-white/10 font-extrabold text-white">
                  <tr>
                    <td className="px-3 py-2 text-center">합계</td>
                    <td className="px-3 py-2 text-amber-200">
                      {data.unloadingPicklistSummary.skuCount}종
                    </td>
                    <td className="px-3 py-2 text-white/60">-</td>
                    <td className="px-3 py-2 text-white/60">-</td>
                    <td className="px-3 py-2 text-white/85">
                      즉시출고 {data.unloadingPicklistSummary.shippableOrderCount}송장
                      {data.unloadingPicklistSummary.companionNormalLineCount > 0
                        ? ` · 동반정상 ${data.unloadingPicklistSummary.companionNormalLineCount}건 창고선반 피킹`
                        : ''}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {data.unloadingPicklistSummary.totalInboundQty.toLocaleString('ko-KR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-300">
                      {data.unloadingPicklistSummary.totalSeparateQty.toLocaleString('ko-KR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {data.unloadingPicklistSummary.totalRemainingPutawayQty.toLocaleString('ko-KR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {data.unloadingPicklistSummary.shippableOrderCount}
                    </td>
                    <td className="px-3 py-2 text-center text-emerald-200">
                      {data.unloadingPicklistSummary.allSufficient ? '100%' : '확인'}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {/* Today's Inbound Supply Strip */}
      {data && data.todaySupplyBySku.length > 0 && subTab === 'today' && (
        <div className="rounded-xl border border-white/15 bg-slate-950/40 p-3 text-xs">
          <div className="mb-2 font-bold text-emerald-200">
            기준일({data.targetDate}) 입고 배정 현황 (전산 재고와 무관하게 입고수량 선입선출 차감)
          </div>
          <div className="flex flex-wrap gap-2">
            {data.todaySupplyBySku.map((sup, idx) => (
              <div
                key={`${sup.sku}-${idx}`}
                className="rounded-lg border border-white/15 bg-black/30 px-2.5 py-1.5"
              >
                <span className="font-mono font-bold text-sky-200">{sup.sku}</span>{' '}
                <span className="text-white">{sup.productName}</span>
                {sup.boxNo && (
                  <span className="ml-1.5 rounded bg-amber-400/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                    박스 {sup.boxNo}
                  </span>
                )}
                {sup.location && (
                  <span className="ml-1 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-white/75">
                    {sup.location}
                  </span>
                )}
                <span className="mx-1.5 text-white/40">|</span>
                <span className="text-emerald-300">
                  입고 {sup.expectedQty} / 배정 {sup.allocatedQty} / 잔여 {sup.remainingQty}
                </span>
                <span className="ml-1.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/75">
                  {sup.sourceLabel}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Table Panel */}
      <div className="rounded-2xl border border-white/15 bg-slate-950/60 p-5">
        {subTab === 'today' && data && (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-emerald-300">
                  오늘({data.targetDate}) 입고 매칭 — 즉시 재출력 대상 ({data.todayMatched.length}건)
                </h3>
                <p className="text-xs text-white/65">
                  실물 컨테이너 도착 확인 후 선택 건을 CJ 재출력 엑셀로 다운로드하고 새 송장 발번 대상으로 전환하세요.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="picklist-xlsx-download-btn"
                  onClick={() => void handlePicklistXlsxDownload()}
                  disabled={picklistExporting}
                  className="rounded-xl bg-amber-300 px-4 py-2.5 text-sm font-black text-slate-950 shadow hover:bg-amber-200 disabled:opacity-45"
                >
                  {picklistExporting
                    ? '피킹표 생성 중...'
                    : '📦 하차 즉시 분리 피킹표(.xlsx)'}
                </button>
                <button
                  type="button"
                  data-testid="picklist-pickle-share-btn"
                  onClick={() => void handleSharePicklistToPickle()}
                  disabled={sharingPicklist}
                  className="rounded-xl bg-violet-300 px-4 py-2.5 text-sm font-black text-slate-950 shadow hover:bg-violet-200 disabled:opacity-45"
                >
                  {sharingPicklist ? '공유 준비 중...' : '📲 피클 원클릭 공유'}
                </button>
                <button
                  type="button"
                  data-testid="cj-reprint-download-btn"
                  onClick={() => void handleCjReprintDownload()}
                  disabled={exporting || selectedIds.size === 0}
                  className="rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-black text-slate-950 shadow hover:bg-emerald-300 disabled:opacity-45"
                >
                  {exporting
                    ? '엑셀 생성 중...'
                    : `CJ 재출력용 엑셀 다운로드 (${selectedIds.size}건)`}
                </button>
                <button
                  type="button"
                  data-testid="mark-ready-reprint-btn"
                  onClick={() => void handleMarkReadyForReprint()}
                  disabled={transitioning || selectedIds.size === 0}
                  className="rounded-xl bg-sky-400 px-4 py-2.5 text-sm font-black text-slate-950 shadow hover:bg-sky-300 disabled:opacity-45"
                >
                  {transitioning
                    ? '전환 중...'
                    : `새 송장 발번 대상으로 전환 (${selectedIds.size}건)`}
                </button>
              </div>
            </div>
            {renderRowsTable(data.todayMatched, {
              selectable: true,
              emptyText: '기준일에 즉시 재출력 가능한 입고 매칭 주문이 없습니다.',
            })}
          </>
        )}

        {subTab === 'future' && data && (
          <>
            <h3 className="mb-3 text-base font-extrabold text-amber-300">
              당일 수량 초과 / 추후 입고예정 건 ({data.futureOrOverflow.length}건)
            </h3>
            {renderRowsTable(data.futureOrOverflow, {
              emptyText: '당일 초과 또는 추후 입고예정 대기 건이 없습니다.',
            })}
          </>
        )}

        {subTab === 'unscheduled' && data && (
          <>
            <h3 className="mb-3 text-base font-extrabold text-white">
              입고일정 미확인 건 ({data.unscheduled.length}건)
            </h3>
            {renderRowsTable(data.unscheduled, {
              emptyText: '입고일정 미확인 건이 없습니다.',
            })}
          </>
        )}

        {subTab === 'cancelled' && data && (
          <>
            <h3 className="mb-3 text-base font-extrabold text-red-300">
              대기 중 취소 자동 제외 ({data.cancelledExcluded.length}건)
            </h3>
            {renderRowsTable(data.cancelledExcluded, {
              emptyText: '대기 도중 취소로 자동 제외된 건이 없습니다.',
            })}
          </>
        )}

        {subTab === 'reprinted' && data && (
          <>
            <h3 className="mb-3 text-base font-extrabold text-sky-300">
              최근 새 송장 재출력 완료 ({data.reprinted.length}건)
            </h3>
            {renderRowsTable(data.reprinted, {
              emptyText: '재출력 완료 내역이 아직 없습니다.',
            })}
          </>
        )}

        {subTab === 'cancel_approval' && data && (
          <>
            <h3 className="mb-3 text-base font-extrabold text-purple-200">
              사무실 회수·폐기 완료 — 쇼핑몰 취소 승인 가능 송장 ({data.cancelApprovalReady.length}건)
            </h3>
            {data.cancelApprovalReady.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-white/5 py-10 text-center text-sm text-white/60">
                취소 승인 가능한 회수 송장이 없습니다.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-white/15 text-xs text-white/60">
                    <tr>
                      <th className="px-3 py-2.5">폐기 송장번호</th>
                      <th className="px-3 py-2.5">판매처</th>
                      <th className="px-3 py-2.5">주문번호</th>
                      <th className="px-3 py-2.5">상품 내역</th>
                      <th className="px-3 py-2.5">회수·폐기 확인</th>
                      <th className="px-3 py-2.5">사방넷 · 쇼핑몰 후속 취소</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 text-xs">
                    {data.cancelApprovalReady.map((item) => (
                      <tr key={item.normalizedTrackingNumber} className="hover:bg-white/5">
                        <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-white">
                          {item.trackingNumber}
                        </td>
                        <td className="px-3 py-3 text-white">
                          {item.marketplaceNames.join(', ') || '-'}
                        </td>
                        <td className="px-3 py-3 font-mono text-white/85">
                          {item.orderNumbers.join(', ') || '-'}
                        </td>
                        <td className="px-3 py-3 text-white/80">{item.productSummary}</td>
                        <td className="whitespace-nowrap px-3 py-3 text-emerald-300">
                          취소 승인 가능 ({formatKstDateTime(item.recalledAt)}
                          {item.recalledByLabel ? ` · ${item.recalledByLabel}` : ''})
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1.5">
                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
                                item.sabangnetCancelStatus === 'completed'
                                  ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100'
                                  : item.sabangnetCancelStatus === 'failed'
                                    ? 'border-red-300/70 bg-red-600/40 text-red-100'
                                    : 'border-amber-300/60 bg-amber-500/25 text-amber-100'
                              }`}
                            >
                              사방넷 취소:{' '}
                              {item.sabangnetCancelStatus === 'completed'
                                ? `완료${item.sabangnetCancelledAt ? ` (${formatKstDateTime(item.sabangnetCancelledAt)})` : ''}`
                                : item.sabangnetCancelStatus === 'failed'
                                  ? '실패'
                                  : item.sabangnetCancelStatus === 'not_applicable'
                                    ? '해당없음'
                                    : '대기'}
                            </span>
                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
                                item.mallCancelStatus === 'completed'
                                  ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100'
                                  : item.mallCancelStatus === 'failed'
                                    ? 'border-red-300/70 bg-red-600/40 text-red-100'
                                    : 'border-amber-300/60 bg-amber-500/25 text-amber-100'
                              }`}
                            >
                              쇼핑몰 취소승인:{' '}
                              {item.mallCancelStatus === 'completed'
                                ? `완료${item.mallCancelApprovedAt ? ` (${formatKstDateTime(item.mallCancelApprovedAt)})` : ''}`
                                : item.mallCancelStatus === 'failed'
                                  ? '실패'
                                  : item.mallCancelStatus === 'not_applicable'
                                    ? '해당없음'
                                    : '대기'}
                            </span>
                          </div>
                          {item.cancelFollowupError && (
                            <div className="mt-1 text-[11px] text-red-300">
                              사유: {item.cancelFollowupError}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
