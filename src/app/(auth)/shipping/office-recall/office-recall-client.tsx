'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Barcode,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import {
  playErrorBuzzer,
  playSuccessChime,
  speakScanMessage,
  unlockScanAudio,
} from '@/lib/shipping/scan-audio'
import type {
  CancelFollowupStatus,
  OfficeRecallCategory,
  OfficeRecallHubItem,
  OfficeRecallHubSummary,
  OfficeRecallScanResponse,
  SpecialReviewStatus,
} from '@/lib/shipping/office-recall-hub'
import {
  ActiveWarehouseInspectionCard,
  InspectionStatusBadges,
} from '@/components/shipping/warehouse-return-inspection-panel'
import { CsWorkspaceSwitcher } from '@/components/cs/cs-workspace-switcher'

type HubTab =
  | 'all'
  | 'cancel'
  | 'unshipped_soldout'
  | 'exchange_return'
  | 'special_review'
  | 'pending_unrecalled'

type ForcedMode = 'auto' | OfficeRecallCategory

interface SessionScanLogEntry {
  key: string
  scannedAt: string
  trackingNumber: string
  category: OfficeRecallCategory
  categoryLabel: string
  reason: string
  alreadyRecalled: boolean
}

const MODE_OPTIONS: Array<{ value: ForcedMode; label: string; activeClass: string }> = [
  { value: 'auto', label: '자동판별(기본)', activeClass: 'bg-slate-900 text-white' },
  { value: 'cancel', label: '취소', activeClass: 'bg-rose-600 text-white' },
  { value: 'unshipped_soldout', label: '품절미발송', activeClass: 'bg-amber-600 text-white' },
  { value: 'exchange_return', label: '교환·반품', activeClass: 'bg-sky-600 text-white' },
  { value: 'special_review', label: '특이건', activeClass: 'bg-red-700 text-white' },
]

const CATEGORY_BADGE_CLASS: Record<OfficeRecallCategory, string> = {
  cancel: 'border-rose-300 bg-rose-100 text-rose-800',
  unshipped_soldout: 'border-amber-300 bg-amber-100 text-amber-900',
  exchange_return: 'border-sky-300 bg-sky-100 text-sky-900',
  special_review: 'border-red-500 bg-red-600 text-white',
}

const CATEGORY_CARD_THEME: Record<OfficeRecallCategory, string> = {
  cancel: 'border-rose-300 bg-rose-50/70',
  unshipped_soldout: 'border-amber-300 bg-amber-50/70',
  exchange_return: 'border-sky-300 bg-sky-50/70',
  special_review: 'border-red-500 bg-red-50 ring-2 ring-red-300',
}

const CATEGORY_LABELS: Record<OfficeRecallCategory, string> = {
  cancel: '취소',
  unshipped_soldout: '품절미발송',
  exchange_return: '교환·반품',
  special_review: '특이건',
}

const FOLLOWUP_STATUS_LABELS: Record<CancelFollowupStatus, string> = {
  pending: '대기',
  in_progress: '진행중',
  completed: '완료',
  failed: '실패',
  not_applicable: '해당없음',
}

const SPECIAL_STATUS_LABELS: Record<SpecialReviewStatus, string> = {
  not_applicable: '해당없음',
  pending_bot: '확인대기',
  bot_investigating: '역추적중',
  resolved: '조치완료',
}

function formatKstTime(iso: string | null | undefined): string {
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

function formatMmDd(dateStr: string | null | undefined): string {
  if (!dateStr) return '미정'
  const parts = dateStr.split('-')
  if (parts.length === 3) return `${parts[1]}/${parts[2]}`
  return dateStr
}

function FollowupPill({
  label,
  status,
  error,
}: {
  label: string
  status: CancelFollowupStatus
  error?: string | null
}) {
  const cls =
    status === 'completed'
      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
      : status === 'in_progress'
        ? 'border-sky-300 bg-sky-50 text-sky-800'
        : status === 'failed'
          ? 'border-red-300 bg-red-50 text-red-800'
          : status === 'not_applicable'
            ? 'border-slate-200 bg-slate-100 text-slate-500'
            : 'border-amber-300 bg-amber-50 text-amber-800'

  return (
    <span
      title={error ?? undefined}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-bold ${cls}`}
    >
      <span>{label}:</span>
      <span>{FOLLOWUP_STATUS_LABELS[status]}</span>
    </span>
  )
}

export function OfficeRecallClient() {
  const scanInputRef = useRef<HTMLInputElement>(null)

  const [trackingInput, setTrackingInput] = useState('')
  const [forcedMode, setForcedMode] = useState<ForcedMode>('auto')
  const [memoInput, setMemoInput] = useState('')
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [lastScan, setLastScan] = useState<OfficeRecallScanResponse | null>(null)
  const [sessionLogs, setSessionLogs] = useState<SessionScanLogEntry[]>([])
  const [undoFeedback, setUndoFeedback] = useState<string | null>(null)
  const [inspectingItem, setInspectingItem] = useState<OfficeRecallHubItem | null>(null)

  const [summary, setSummary] = useState<OfficeRecallHubSummary | null>(null)
  const [items, setItems] = useState<OfficeRecallHubItem[]>([])
  const [loading, setLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<HubTab>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [followupOnly, setFollowupOnly] = useState(false)
  const [rowBusyId, setRowBusyId] = useState<string | null>(null)

  const focusScanner = useCallback(() => {
    window.requestAnimationFrame(() => {
      scanInputRef.current?.focus()
    })
  }, [])

  const loadList = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      qs.set('tab', activeTab)
      if (searchQuery.trim()) qs.set('search', searchQuery.trim())
      if (followupOnly) qs.set('followup', 'pending')
      qs.set('limit', '200')

      const res = await fetch(`/api/shipping/office-recalls?${qs.toString()}`, {
        cache: 'no-store',
      })
      if (!res.ok) return
      const json = (await res.json()) as {
        ok?: boolean
        summary?: OfficeRecallHubSummary
        items?: OfficeRecallHubItem[]
      }
      if (json.summary) setSummary(json.summary)
      if (Array.isArray(json.items)) setItems(json.items)
    } catch {
      // Non-fatal
    } finally {
      setLoading(false)
    }
  }, [activeTab, searchQuery, followupOnly])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    focusScanner()
  }, [focusScanner])

  const handleScanSubmit = async (e: FormEvent) => {
    e.preventDefault()
    unlockScanAudio()
    const raw = trackingInput.trim()
    if (!raw) {
      focusScanner()
      return
    }

    setScanning(true)
    setScanError(null)
    setUndoFeedback(null)
    try {
      const res = await fetch('/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackingNumber: raw,
          forcedCategory: forcedMode,
          memo: memoInput.trim() || undefined,
        }),
      })
      const json = (await res.json()) as OfficeRecallScanResponse & { error?: string }
      if (!res.ok || !json.ok) {
        setScanError(json.error ?? '스캔 처리에 실패했습니다.')
        playErrorBuzzer()
        speakScanMessage('오류입니다')
        return
      }

      // Play category-specific Korean TTS + audio cue
      if (json.isSpecial || json.category === 'special_review') {
        playErrorBuzzer()
      } else {
        playSuccessChime()
      }
      speakScanMessage(json.ttsText)

      setLastScan(json)
      setTrackingInput('')
      setMemoInput('')
      setSessionLogs((prev) =>
        [
          {
            key: `${json.id}-${Date.now()}`,
            scannedAt: new Date().toISOString(),
            trackingNumber: json.trackingNumber,
            category: json.category,
            categoryLabel: json.categoryLabel,
            reason: json.classificationReason,
            alreadyRecalled: json.alreadyRecalled,
          },
          ...prev,
        ].slice(0, 20),
      )

      if (json.category === 'exchange_return') {
        setInspectingItem(json.item)
      } else {
        setInspectingItem(null)
      }

      await loadList()
    } catch {
      setScanError('스캔 요청 중 네트워크 오류가 발생했습니다.')
      playErrorBuzzer()
    } finally {
      setScanning(false)
      focusScanner()
    }
  }

  const handlePatchRow = async (
    id: string,
    patch: Record<string, unknown>,
    refocusAfter = true,
  ) => {
    setRowBusyId(id)
    setScanError(null)
    try {
      const res = await fetch(`/api/shipping/office-recalls/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const json = (await res.json()) as { ok?: boolean; error?: string; item?: OfficeRecallHubItem }
      if (!res.ok || !json.ok || !json.item) {
        setScanError(json.error ?? '상태 변경에 실패했습니다.')
        return
      }
      if (lastScan && lastScan.id === id) {
        setLastScan({
          ...lastScan,
          category: json.item.category,
          categoryLabel: json.item.categoryLabel,
          subReason: json.item.subReason,
          classificationReason: json.item.classificationReason,
          isSpecial: json.item.isSpecial,
          item: json.item,
        })
      }
      if (inspectingItem && inspectingItem.id === id) {
        setInspectingItem(json.item)
      }
      await loadList()
    } catch {
      setScanError('상태 변경 중 네트워크 오류가 발생했습니다.')
    } finally {
      setRowBusyId(null)
      if (refocusAfter) focusScanner()
    }
  }

  const handleUndoScan = async (id: string) => {
    setRowBusyId(id)
    setScanError(null)
    setUndoFeedback(null)
    try {
      const res = await fetch(`/api/shipping/office-recalls/${id}/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '사무실 실수 스캔 취소' }),
      })
      const json = (await res.json()) as { ok?: boolean; error?: string; message?: string }
      if (!res.ok || !json.ok) {
        setScanError(json.error ?? '실수 스캔 취소에 실패했습니다.')
        return
      }
      setUndoFeedback(json.message ?? '실수 스캔이 취소되었습니다.')
      if (lastScan && lastScan.id === id) {
        setLastScan(null)
      }
      if (inspectingItem && inspectingItem.id === id) {
        setInspectingItem(null)
      }
      await loadList()
    } catch {
      setScanError('실수 스캔 취소 중 네트워크 오류가 발생했습니다.')
    } finally {
      setRowBusyId(null)
      focusScanner()
    }
  }

  const exportUrl = (() => {
    const qs = new URLSearchParams()
    if (searchQuery.trim()) qs.set('search', searchQuery.trim())
    if (followupOnly) qs.set('followup', 'pending')
    return `/api/shipping/office-recalls/export${qs.toString() ? `?${qs.toString()}` : ''}`
  })()

  const specialPendingCount = summary?.specialReviewPending ?? 0
  const problemAlertCount = summary?.problemAlertCount ?? 0

  return (
    <div className="space-y-4 pb-10">
      <CsWorkspaceSwitcher
        active="office-recall"
        badges={{ 'office-recall': problemAlertCount > 0 ? problemAlertCount : undefined }}
      />

      {/* Top Header + Quick Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
            회수송장 스캔·폐기
          </h1>
          <p className="text-xs text-slate-500">
            물류에서 회수된 구 송장 바코드를 스캔하면 즉시 폐기 확정 + 4대 유형 자동 분류 + 오카 봇 연쇄 처리가 실행됩니다.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
          <Link
            href="/shipping/scan"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-700 hover:bg-slate-50"
          >
            <Truck className="h-3.5 w-3.5" />
            물류 출고 스캔
          </Link>
          <Link
            href="/shipping/scan?tab=reprint_queue"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-emerald-800 hover:bg-emerald-100"
          >
            입고대기 재출력·하차분리 피킹
            <ExternalLink className="h-3 w-3" />
          </Link>
          <Link
            href="/cs"
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sky-800 hover:bg-sky-100"
          >
            상품검수/CS
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {/* Prominent Urgent Alert Banner for Special / Problem Hold Cases */}
      {problemAlertCount > 0 && (
        <div
          role="alert"
          data-testid="special-review-alert-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-red-400 bg-gradient-to-r from-red-600 to-amber-600 px-4 py-3 text-white shadow-md"
        >
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 shrink-0" />
            <div className="text-sm font-extrabold">
              🚨 특이건 · 문제건 확인 필요 ({problemAlertCount}건)
              <span className="ml-2 text-xs font-semibold text-amber-100">
                특이건 점검대기 {specialPendingCount}건 · 교환·반품 문제보류 {summary?.warehouseIssueHold ?? 0}건
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {specialPendingCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('special_review')
                  focusScanner()
                }}
                className="rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-red-700 hover:bg-red-50"
              >
                🚨 특이건 바로보기 ({specialPendingCount})
              </button>
            )}
            {(summary?.warehouseIssueHold ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('exchange_return')
                  focusScanner()
                }}
                className="rounded-lg bg-amber-950/60 px-3 py-1.5 text-xs font-extrabold text-white ring-1 ring-white/40 hover:bg-amber-950/80"
              >
                교환·반품 문제보류 ({summary?.warehouseIssueHold ?? 0})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <button
          type="button"
          onClick={() => {
            setActiveTab('all')
            focusScanner()
          }}
          className="rounded-xl border bg-white p-3 text-left transition hover:border-slate-400"
        >
          <div className="text-[11px] font-bold text-slate-500">오늘 스캔·폐기 총계</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
            {summary?.todayScannedTotal ?? 0}
            <span className="ml-1 text-xs font-semibold text-slate-400">
              / 누적 {summary?.totalDiscarded ?? 0}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('cancel')
            focusScanner()
          }}
          className="rounded-xl border border-rose-200 bg-rose-50/40 p-3 text-left transition hover:border-rose-400"
        >
          <div className="text-[11px] font-bold text-rose-700">[취소]</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-rose-900">
            {summary?.cancelTotal ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-rose-700">
            완료 {summary?.cancelCompleted ?? 0} · 대기 {summary?.cancelPending ?? 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('unshipped_soldout')
            focusScanner()
          }}
          className="rounded-xl border border-amber-200 bg-amber-50/40 p-3 text-left transition hover:border-amber-400"
        >
          <div className="text-[11px] font-bold text-amber-800">[품절미발송]</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-amber-950">
            {summary?.unshippedTotal ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-amber-800">
            입고매칭 {summary?.unshippedEtaMatched ?? 0} · 미정 {summary?.unshippedEtaUnknown ?? 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('exchange_return')
            focusScanner()
          }}
          className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 text-left transition hover:border-sky-400"
        >
          <div className="text-[11px] font-bold text-sky-800">[교환·반품]</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-sky-950">
            {summary?.exchangeReturnTotal ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-sky-800">
            검수대기 {summary?.warehouseInspectionPending ?? 0} · 보류 {summary?.warehouseIssueHold ?? 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('special_review')
            focusScanner()
          }}
          className={`rounded-xl border p-3 text-left transition ${
            specialPendingCount > 0
              ? 'border-red-400 bg-red-50 ring-1 ring-red-300'
              : 'border-slate-200 bg-white hover:border-red-300'
          }`}
        >
          <div className="text-[11px] font-extrabold text-red-700">🚨 특이건 확인 필요</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-red-700">
            {specialPendingCount}
            <span className="ml-1 text-xs font-semibold text-red-400">
              / 총 {summary?.specialReviewTotal ?? 0}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-red-600">부분취소·미매칭·기출고충돌</div>
        </button>

        <button
          type="button"
          data-testid="kpi-unrecalled-pending"
          onClick={() => {
            setActiveTab('pending_unrecalled')
            focusScanner()
          }}
          className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 text-left transition hover:border-indigo-400"
        >
          <div className="text-[11px] font-bold text-indigo-800">물류 미회수 대기</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-indigo-950">
            {summary?.unrecalledPendingCount ?? 0}
            <span className="ml-0.5 text-xs font-bold">건</span>
          </div>
          <div className="mt-0.5 text-[11px] text-indigo-700">클릭 시 즉시 조회 →</div>
        </button>
      </div>

      {/* Continuous Barcode Scan Bar + Instant Result Card + Recent Session Mini Log */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-3 lg:col-span-2">
          <div className="rounded-xl border-2 border-slate-900 bg-white p-4 shadow-sm">
            {/* Forced Mode Toggle Pills */}
            <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="스캔 분류 모드">
              <span className="mr-1 text-xs font-bold text-slate-500">분류 모드:</span>
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    unlockScanAudio()
                    setForcedMode(opt.value)
                    focusScanner()
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-extrabold transition ${
                    forcedMode === opt.value
                      ? opt.activeClass
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleScanSubmit} className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[240px]">
                  <Barcode className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                  <input
                    ref={scanInputRef}
                    data-testid="office-recall-barcode-input"
                    type="text"
                    autoFocus
                    value={trackingInput}
                    onChange={(e) => setTrackingInput(e.target.value)}
                    placeholder="운송장 바코드를 스캔하세요 (Enter 자동 제출 · 하이픈 자동 제거)"
                    className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-3 pl-10 pr-4 font-mono text-lg font-extrabold text-slate-900 placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={scanning}
                  className="rounded-xl bg-slate-900 px-6 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-slate-800 disabled:opacity-50"
                >
                  {scanning ? '판별 중...' : '스캔 · 폐기 확정'}
                </button>
              </div>
              <input
                type="text"
                value={memoInput}
                onChange={(e) => setMemoInput(e.target.value)}
                placeholder="선택 한 줄 메모 (예: 박스 파손 확인, 고객 변경요청 등)"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
              />
            </form>

            {scanError && (
              <div className="mt-2.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
                {scanError}
              </div>
            )}
            {undoFeedback && (
              <div className="mt-2.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                {undoFeedback}
              </div>
            )}
          </div>

          {/* Instant Verdict Large Card */}
          {lastScan && (
            <div
              data-testid="instant-verdict-card"
              className={`rounded-xl border-2 p-4 shadow-sm ${CATEGORY_CARD_THEME[lastScan.category]}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-lg border px-2.5 py-1 text-sm font-extrabold ${CATEGORY_BADGE_CLASS[lastScan.category]}`}
                  >
                    [{lastScan.categoryLabel}]
                  </span>
                  <span className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-extrabold text-white">
                    종이송장 폐기완료
                  </span>
                  {lastScan.alreadyRecalled && (
                    <span className="rounded-lg border border-amber-400 bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                      중복 스캔 (기존 폐기 유지)
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 text-xs font-bold text-slate-700">
                    <span>유형 변경:</span>
                    <select
                      aria-label="방금 스캔 송장 유형 변경"
                      value={lastScan.category}
                      disabled={rowBusyId === lastScan.id}
                      onChange={(e) =>
                        void handlePatchRow(lastScan.id, {
                          category: e.target.value,
                          notifyWebhook: true,
                        })
                      }
                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-900"
                    >
                      <option value="cancel">취소</option>
                      <option value="unshipped_soldout">품절미발송</option>
                      <option value="exchange_return">교환·반품</option>
                      <option value="special_review">특이건</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={rowBusyId === lastScan.id}
                    onClick={() => void handleUndoScan(lastScan.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-400 bg-white px-2.5 py-1 text-xs font-extrabold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    실수 스캔 취소
                  </button>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <div className="font-mono text-2xl font-black text-slate-950">
                  {lastScan.trackingNumber}
                </div>
                <div className="text-sm font-bold text-slate-800">
                  {lastScan.item.marketplaceName}
                  {lastScan.item.marketplaceOrderId && (
                    <span className="ml-2 font-mono text-xs text-slate-600">
                      주문: {lastScan.item.marketplaceOrderId}
                    </span>
                  )}
                  {lastScan.item.sabangnetOrderId && (
                    <span className="ml-2 font-mono text-xs text-indigo-700">
                      사방넷: {lastScan.item.sabangnetOrderId}
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-2 rounded-lg bg-white/85 px-3 py-2 text-sm font-bold text-slate-900 ring-1 ring-black/10">
                판정 사유: {lastScan.classificationReason}
                {lastScan.category === 'unshipped_soldout' && lastScan.item.matchedInboundDate && (
                  <span className="ml-2 rounded bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-800">
                    입고예정: {formatMmDd(lastScan.item.matchedInboundDate)}
                  </span>
                )}
              </div>

              {lastScan.item.items.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-slate-800">
                  {lastScan.item.items.map((it, i) => (
                    <li key={`${it.sku ?? it.productName}-${i}`} className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold">{it.productName}</span>
                      {it.optionName && <span className="text-slate-600">({it.optionName})</span>}
                      {it.sku && (
                        <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] ring-1 ring-slate-200">
                          {it.sku}
                        </span>
                      )}
                      <span className="font-mono font-extrabold">×{it.quantity}</span>
                      {typeof it.availableStock === 'number' && (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${
                            it.availableStock <= 0
                              ? 'bg-red-100 text-red-700'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          창고재고 {it.availableStock}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {lastScan.item.remainingNormalItems.length > 0 && (
                <div className="mt-2 rounded-lg border border-amber-400 bg-amber-100/90 px-3 py-2 text-xs font-bold text-amber-950">
                  ⚠️ 취소/품절 외 잔여 정상 품목 {lastScan.item.remainingNormalItems.length}건 — 재출력 대기열에 자동 연결됨
                </div>
              )}

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {lastScan.category === 'cancel' && (
                  <>
                    <FollowupPill label="쇼핑몰 취소" status={lastScan.item.mallCancelStatus} error={lastScan.item.mallCancelError} />
                    <FollowupPill label="사방넷 취소" status={lastScan.item.sabangnetCancelStatus} error={lastScan.item.sabangnetCancelError} />
                    <FollowupPill label="CJ 취소" status={lastScan.item.cjCancelStatus} />
                  </>
                )}
                {lastScan.category === 'unshipped_soldout' && (
                  <>
                    <span className="rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                      미발 기록 완료
                    </span>
                    <span className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                      입고예정: {formatMmDd(lastScan.item.matchedInboundDate)}
                    </span>
                  </>
                )}
                {lastScan.category === 'exchange_return' && (
                  <InspectionStatusBadges item={lastScan.item} />
                )}
                {lastScan.category === 'special_review' && (
                  <span className="rounded border border-red-400 bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-red-900">
                    총괄봇 점검: {SPECIAL_STATUS_LABELS[lastScan.item.specialReviewStatus]}
                  </span>
                )}
                {lastScan.webhookEvent && (
                  <span className="ml-auto text-[11px] font-semibold text-slate-500">
                    웹훅: {lastScan.webhookEvent}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Inline Warehouse Inspection Card for Exchange/Return */}
          {inspectingItem && (
            <ActiveWarehouseInspectionCard
              item={inspectingItem}
              onCompleted={(updated) => {
                setInspectingItem(updated)
                if (lastScan && lastScan.id === updated.id) {
                  setLastScan({ ...lastScan, item: updated })
                }
                void loadList()
                focusScanner()
              }}
              onClose={() => {
                setInspectingItem(null)
                focusScanner()
              }}
            />
          )}
        </div>

        {/* Recent Session Scan Mini Log */}
        <div className="rounded-xl border bg-white p-3.5 shadow-xs">
          <div className="flex items-center justify-between border-b pb-2">
            <h2 className="text-xs font-extrabold text-slate-800">
              최근 연속 스캔 로그 ({sessionLogs.length})
            </h2>
            <span className="text-[11px] text-slate-400">현재 세션</span>
          </div>
          {sessionLogs.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              운송장을 스캔하면 최근 처리 이력이 여기에 실시간 누적됩니다.
            </p>
          ) : (
            <ul className="mt-2 max-h-72 space-y-1.5 overflow-y-auto">
              {sessionLogs.map((log) => (
                <li
                  key={log.key}
                  className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono font-bold text-slate-900">{log.trackingNumber}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-extrabold ${CATEGORY_BADGE_CLASS[log.category]}`}
                    >
                      {log.categoryLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-600">
                    {log.alreadyRecalled ? '[중복] ' : ''}
                    {log.reason}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Bottom Tabbed Table */}
      <div className="rounded-xl border bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="회수송장 분류 탭">
            {(
              [
                { id: 'all', label: '전체', count: summary?.totalDiscarded ?? 0 },
                { id: 'cancel', label: '취소 처리현황', count: summary?.cancelTotal ?? 0 },
                { id: 'unshipped_soldout', label: '품절미발송 기록부', count: summary?.unshippedTotal ?? 0 },
                { id: 'exchange_return', label: '교환·반품', count: summary?.exchangeReturnTotal ?? 0 },
                { id: 'special_review', label: '🚨 특이건', count: summary?.specialReviewTotal ?? 0 },
                { id: 'pending_unrecalled', label: '물류 미회수 대기', count: summary?.unrecalledPendingCount ?? 0 },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                  activeTab === tab.id
                    ? tab.id === 'special_review'
                      ? 'bg-red-600 text-white'
                      : 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span className="rounded-full bg-black/10 px-1.5 py-0.2 text-[11px] tabular-nums">
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="운송장·주문번호·사방넷·SKU·상품명"
                className="w-56 rounded-lg border border-slate-300 py-1.5 pl-8 pr-2.5 text-xs focus:border-slate-700 focus:outline-none"
              />
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={followupOnly}
                onChange={(e) => setFollowupOnly(e.target.checked)}
                className="rounded border-slate-300"
              />
              후속 미처리만
            </label>
            <button
              type="button"
              onClick={() => void loadList()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              새로고침
            </button>
            <a
              href={exportUrl}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-emerald-800"
            >
              <Download className="h-3.5 w-3.5" />
              엑셀(.xlsx) 다운로드
            </a>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-slate-50 text-[11px] font-bold text-slate-600">
              <tr>
                <th className="px-3 py-2.5">{activeTab === 'pending_unrecalled' ? '등록시각' : '스캔시각'}</th>
                <th className="px-3 py-2.5">운송장번호</th>
                <th className="px-3 py-2.5">분류 / 유형 변경</th>
                <th className="px-3 py-2.5">판매처 · 주문번호 · 사방넷</th>
                <th className="px-3 py-2.5">상품 / SKU / 수량</th>
                <th className="px-3 py-2.5">판정사유 / 입고예정</th>
                <th className="px-3 py-2.5">봇 후속 처리 상태</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    {loading ? '목록을 불러오는 중입니다...' : '해당 조건의 회수송장 내역이 없습니다.'}
                  </td>
                </tr>
              ) : (
                items.map((row) => (
                  <tr
                    key={row.id}
                    className={`hover:bg-slate-50 ${
                      row.isProblemAlert ? 'bg-red-50/40' : ''
                    }`}
                  >
                    <td className="px-3 py-2.5 whitespace-nowrap text-slate-600">
                      <div>{formatKstTime(row.recalledAt ?? row.registeredAt ?? row.updatedAt)}</div>
                      {row.logisticsBlockedAt && (
                        <div className="mt-0.5 inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          물류차단 {row.logisticsBlockedCount}회
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="font-mono text-xs font-extrabold text-slate-900">
                        {row.trackingNumber}
                      </div>
                      <span
                        className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          row.recallStatus === 'recalled_and_discarded'
                            ? 'bg-slate-900 text-white'
                            : 'bg-indigo-100 text-indigo-800'
                        }`}
                      >
                        {row.recallStatus === 'recalled_and_discarded' ? '폐기완료' : '미회수'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <span
                          className={`inline-block w-fit rounded border px-2 py-0.5 text-[11px] font-extrabold ${CATEGORY_BADGE_CLASS[row.category]}`}
                        >
                          {CATEGORY_LABELS[row.category]}
                        </span>
                        <select
                          aria-label={`${row.trackingNumber} 유형 변경`}
                          value={row.category}
                          disabled={rowBusyId === row.id}
                          onChange={(e) =>
                            void handlePatchRow(
                              row.id,
                              { category: e.target.value, notifyWebhook: true },
                              false,
                            )
                          }
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700"
                        >
                          <option value="cancel">취소</option>
                          <option value="unshipped_soldout">품절미발송</option>
                          <option value="exchange_return">교환·반품</option>
                          <option value="special_review">특이건</option>
                        </select>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-slate-800">{row.marketplaceName}</div>
                      {row.marketplaceOrderId && (
                        <div className="font-mono text-[11px] text-slate-600">{row.marketplaceOrderId}</div>
                      )}
                      {row.sabangnetOrderId && (
                        <div className="font-mono text-[11px] font-semibold text-indigo-700">
                          사방넷: {row.sabangnetOrderId}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 max-w-[220px]">
                      {row.items.length > 0 ? (
                        <div className="space-y-0.5">
                          {row.items.slice(0, 2).map((it, idx) => (
                            <div key={`${it.sku ?? it.productName}-${idx}`} className="truncate">
                              <span className="font-semibold text-slate-900">{it.productName}</span>
                              {it.sku && (
                                <span className="ml-1 font-mono text-[10px] text-slate-500">
                                  [{it.sku}]
                                </span>
                              )}
                              <span className="ml-1 font-mono font-bold text-slate-700">×{it.quantity}</span>
                            </div>
                          ))}
                          {row.items.length > 2 && (
                            <div className="text-[10px] text-slate-400">외 {row.items.length - 2}건</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 max-w-[240px]">
                      <div className="text-slate-800">{row.classificationReason}</div>
                      {row.matchedInboundDate && (
                        <div className="mt-0.5 text-[11px] font-bold text-emerald-700">
                          입고예정: {formatMmDd(row.matchedInboundDate)}
                        </div>
                      )}
                      {row.specialReviewNote && (
                        <div className="mt-0.5 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-800">
                          봇 코멘트: {row.specialReviewNote}
                        </div>
                      )}
                      {row.siteProcessNote && row.category === 'exchange_return' && (
                        <div className="mt-0.5 text-[11px] text-slate-600">{row.siteProcessNote}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {row.category === 'cancel' && (
                        <div className="flex flex-wrap items-center gap-1">
                          <FollowupPill label="쇼핑몰" status={row.mallCancelStatus} error={row.mallCancelError} />
                          <FollowupPill label="사방넷" status={row.sabangnetCancelStatus} error={row.sabangnetCancelError} />
                          <FollowupPill label="CJ" status={row.cjCancelStatus} />
                          {row.mallCancelStatus !== 'completed' && (
                            <button
                              type="button"
                              disabled={rowBusyId === row.id}
                              onClick={() =>
                                void handlePatchRow(row.id, { mallCancelStatus: 'completed' }, false)
                              }
                              className="rounded border border-emerald-400 bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50"
                            >
                              몰 완료
                            </button>
                          )}
                          {row.sabangnetCancelStatus !== 'completed' && (
                            <button
                              type="button"
                              disabled={rowBusyId === row.id}
                              onClick={() =>
                                void handlePatchRow(row.id, { sabangnetCancelStatus: 'completed' }, false)
                              }
                              className="rounded border border-sky-400 bg-white px-1.5 py-0.5 text-[10px] font-bold text-sky-700 hover:bg-sky-50"
                            >
                              사방넷 완료
                            </button>
                          )}
                        </div>
                      )}

                      {row.category === 'unshipped_soldout' && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-bold text-amber-900">
                            미발 기록 완료
                          </span>
                          <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">
                            입고예정: {formatMmDd(row.matchedInboundDate)}
                          </span>
                          <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                            {row.reprintStatus === 'reprinted' ? '재출력 완료' : '재출력 대기'}
                          </span>
                        </div>
                      )}

                      {row.category === 'exchange_return' && (
                        <div className="space-y-1">
                          <InspectionStatusBadges item={row} />
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setInspectingItem(row)}
                              className="rounded bg-sky-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-sky-700"
                            >
                              물류 검수
                            </button>
                            <Link
                              href="/orders/claims"
                              className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-sky-700 hover:underline"
                            >
                              클레임 화면
                              <ExternalLink className="h-2.5 w-2.5" />
                            </Link>
                          </div>
                        </div>
                      )}

                      {row.category === 'special_review' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded border px-2 py-0.5 text-[11px] font-extrabold ${
                              row.specialReviewStatus === 'resolved'
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                : row.specialReviewStatus === 'bot_investigating'
                                  ? 'border-sky-300 bg-sky-50 text-sky-800'
                                  : 'border-red-400 bg-red-100 text-red-900'
                            }`}
                          >
                            총괄봇 점검: {SPECIAL_STATUS_LABELS[row.specialReviewStatus]}
                          </span>
                          {row.specialReviewStatus !== 'resolved' && (
                            <button
                              type="button"
                              disabled={rowBusyId === row.id}
                              onClick={() =>
                                void handlePatchRow(row.id, { specialReviewStatus: 'resolved' }, false)
                              }
                              className="rounded border border-emerald-400 bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50"
                            >
                              조치완료
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
