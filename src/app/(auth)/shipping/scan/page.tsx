'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import {
  playErrorBuzzer,
  speakScanMessage,
  triggerCancelBlockedAlert,
  unlockScanAudio,
} from '@/lib/shipping/scan-audio'
import type {
  WaybillBlockErrorCode,
  WaybillOrderSummary,
  WaybillRecallStatus,
  WaybillRecallType,
} from '@/lib/shipping/cancelled-waybill-recall'

import { InboundReprintQueueTab } from '@/components/shipping/inbound-reprint-queue-tab'

type ScanMode = 'logistics' | 'reprint_queue'
type ScanStatus = 'idle' | 'ok' | 'duplicate' | 'not_found' | 'blocked'
type QueueStatus = 'queued' | 'processing' | ScanStatus

interface ScanResult {
  status: ScanStatus
  blocked?: boolean
  errorCode?: WaybillBlockErrorCode
  alreadyShipped?: boolean
  message: string
  tts?: string
  ttsText?: string
  bannerTitle?: string
  actionInstruction?: string
  trackingNumber?: string
  normalizedTrackingNumber?: string
  carrierName?: string
  isPartialCancelCombined?: boolean
  recallType?: WaybillRecallType
  recallTypeLabel?: string
  blockedOrders?: WaybillOrderSummary[]
  remainingNormalOrders?: WaybillOrderSummary[]
  waybillRecallStatus?: WaybillRecallStatus
  logisticsBlockedAt?: string
  order?: { recipientName: string; marketplaceId: string; marketplaceOrderId: string } | null
  items?: { productName: string; quantity: number }[]
  todayCount?: number
}

interface ScanQueueItem {
  id: number
  trackingNumber: string
  status: QueueStatus
  message?: string
  recipientName?: string
  errorCode?: WaybillBlockErrorCode
}

interface ScanCacheEntry {
  trackingNumber: string
  carrierName?: string
  shippedToday: boolean
  order?: { recipientName: string; marketplaceId: string; marketplaceOrderId: string } | null
}

const LOGISTICS_STATUS_STYLE: Record<ScanStatus, string> = {
  idle: 'bg-slate-900',
  ok: 'bg-green-700',
  duplicate: 'bg-amber-600',
  not_found: 'bg-red-800',
  blocked: 'bg-red-700',
}

const LOGISTICS_STATUS_LABEL: Record<ScanStatus, string> = {
  idle: '',
  ok: '✅ 정상 출고 스캔',
  duplicate: '⚠️ 중복',
  not_found: '❌ 비정상',
  blocked: '🚫 출고 금지 (취소건)',
}

function normalizeTrackingNumber(value: string) {
  return value.trim().replace(/[^0-9A-Za-z]/g, '').toUpperCase()
}

function OrderItemsList({ orders }: { orders: WaybillOrderSummary[] }) {
  return (
    <div className="space-y-2">
      {orders.map((ord) => (
        <div
          key={`${ord.orderId}-${ord.shipmentId}`}
          className="rounded-lg border border-white/25 bg-black/25 p-3 text-left text-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-white">
              <span>{ord.marketplaceName}</span>
              <span className="mx-1.5 text-white/50">·</span>
              <span className="font-mono">{ord.marketplaceOrderId}</span>
              {ord.recipientName && (
                <>
                  <span className="mx-1.5 text-white/50">·</span>
                  <span>{ord.recipientName}</span>
                </>
              )}
            </div>
            {ord.blockReason && (
              <span className="rounded-full bg-red-950/90 px-2.5 py-0.5 text-xs font-bold text-red-100 ring-1 ring-red-300/60">
                {ord.blockReason}
              </span>
            )}
          </div>
          {ord.items.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-white/95">
              {ord.items.map((item) => (
                <li key={item.orderItemId} className="flex flex-wrap items-baseline gap-1.5">
                  <span data-no-translate className="font-medium">
                    {item.productName}
                  </span>
                  {item.optionText && (
                    <span className="text-xs text-white/75">({item.optionText})</span>
                  )}
                  <span className="font-mono text-xs font-bold text-yellow-200">
                    × {item.quantity}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}

export default function ScanPage() {
  const logisticsInputRef = useRef<HTMLInputElement>(null)
  const queueRef = useRef<ScanQueueItem[]>([])
  const pausedRef = useRef(false)
  const nextIdRef = useRef(1)
  const cacheRef = useRef<Map<string, ScanCacheEntry>>(new Map())
  const scannedRef = useRef<Set<string>>(new Set())

  const [mode, setMode] = useState<ScanMode>('logistics')
  const [initialReprintDate, setInitialReprintDate] = useState<string | undefined>(undefined)
  const [inputValue, setInputValue] = useState('')
  const [result, setResult] = useState<ScanResult | null>(null)
  const [queue, setQueue] = useState<ScanQueueItem[]>([])
  const [backgroundCount, setBackgroundCount] = useState(0)
  const [paused, setPaused] = useState(false)
  const [cacheReady, setCacheReady] = useState(false)
  const [cacheCount, setCacheCount] = useState(0)
  const [todayCount, setTodayCount] = useState(0)
  const [readyPendingCount, setReadyPendingCount] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [uploadResult, setUploadResult] = useState<{ uploaded: number; failed: number; total: number } | null>(null)
  const [todayReprintMatchCount, setTodayReprintMatchCount] = useState(0)

  const syncQueue = useCallback((next: ScanQueueItem[]) => {
    queueRef.current = next
    setQueue(next)
  }, [])

  const refocus = useCallback(() => {
    setTimeout(() => {
      if (mode === 'logistics') {
        logisticsInputRef.current?.focus()
      }
    }, 60)
  }, [mode])

  const handleFirstGesture = useCallback(() => {
    unlockScanAudio()
  }, [])

  const loadReprintCount = useCallback(async () => {
    try {
      const res = await fetch('/api/bot/shipping/reprint-queue', { method: 'GET', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { counts?: { todayMatched?: number } }
      if (typeof data.counts?.todayMatched === 'number') {
        setTodayReprintMatchCount(data.counts.todayMatched)
      }
    } catch {
      // Non-fatal background refresh error
    }
  }, [])

  useEffect(() => {
    void loadReprintCount()
  }, [loadReprintCount])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sp = new URLSearchParams(window.location.search)
    const tab = (sp.get('tab') || sp.get('mode') || '').trim().toLowerCase()
    const dateParam = sp.get('date')?.trim()
    if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      setInitialReprintDate(dateParam)
    }
    if (tab === 'reprint_queue' || tab === 'reprint' || tab === 'picklist') {
      setMode('reprint_queue')
    }
  }, [])

  useEffect(() => {
    refocus()
  }, [mode, refocus])

  useEffect(() => {
    let cancelled = false

    async function loadInitialData() {
      try {
        const scanRes = await fetch('/api/shipping/scan', { method: 'GET', cache: 'no-store' })
        const data: {
          shipments?: ScanCacheEntry[]
          todayCount?: number
          readyPendingCount?: number
        } = await scanRes.json()
        if (cancelled) return

        const next = new Map<string, ScanCacheEntry>()
        scannedRef.current = new Set()
        for (const shipment of data.shipments ?? []) {
          const normalized = normalizeTrackingNumber(shipment.trackingNumber)
          next.set(normalized, { ...shipment, trackingNumber: normalized })
          if (shipment.shippedToday) scannedRef.current.add(normalized)
        }
        cacheRef.current = next
        setCacheCount(next.size)
        setTodayCount(data.todayCount ?? 0)
        setReadyPendingCount(data.readyPendingCount ?? 0)
        setCacheReady(true)
        refocus()
      } catch {
        if (!cancelled) {
          setResult({ status: 'not_found', message: '송장 목록 로딩 실패', tts: '비정상입니다' })
          speakScanMessage('송장 목록 로딩 실패')
          setCacheReady(true)
        }
      }
    }

    void loadInitialData()
    return () => {
      cancelled = true
    }
  }, [refocus])

  const handleUpload = useCallback(async () => {
    unlockScanAudio()
    if (uploading) return
    setUploading(true)
    setUploadResult(null)
    try {
      const res = await fetch('/api/shipping/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      const data = await res.json()
      const queued = data.queued ?? 0
      const summary = {
        uploaded: (data.uploaded ?? 0) + queued,
        failed: data.failed ?? 0,
        total: data.total ?? 0,
      }
      setUploadResult(summary)
      if (summary.uploaded > 0 || summary.failed > 0) {
        speakScanMessage(
          `${summary.uploaded}건 전송 ${queued > 0 ? '시작' : '완료'}. ${summary.failed > 0 ? `${summary.failed}건 실패.` : ''}`,
        )
      } else {
        speakScanMessage('전송할 건이 없습니다')
      }
      setTimeout(() => setUploadResult(null), 10000)
    } catch {
      speakScanMessage('전송 중 오류가 발생했습니다')
      setUploadResult(null)
    } finally {
      setUploading(false)
      refocus()
    }
  }, [uploading, refocus])

  const persistScan = useCallback(
    async (rawTrackingInput: string, normalized: string, itemId: number) => {
      setBackgroundCount((count) => count + 1)
      try {
        const res = await fetch('/api/shipping/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trackingNumber: rawTrackingInput, includeTodayCount: false }),
        })
        const data = (await res.json()) as ScanResult

        // Server-side Hard Block (HTTP 409 or blocked=true):
        // IMMEDIATELY play buzzer + Korean TTS "오류입니다", pause scanning, NEVER increment counts!
        if (data.blocked || res.status === 409 || data.status === 'blocked') {
          const ttsText = data.ttsText || data.tts || '오류입니다'
          triggerCancelBlockedAlert(ttsText)
          const blockedResult: ScanResult = {
            ...data,
            status: 'blocked',
            blocked: true,
            ttsText,
            trackingNumber: data.trackingNumber || normalized,
            actionInstruction:
              data.actionInstruction
              || '출고 금지 (취소건) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!',
          }
          setResult(blockedResult)
          syncQueue(
            [
              {
                id: itemId,
                trackingNumber: blockedResult.trackingNumber ?? normalized,
                status: 'blocked' as const,
                message: blockedResult.actionInstruction,
                errorCode: blockedResult.errorCode,
              },
              ...queueRef.current.filter((item) => item.id !== itemId),
            ].slice(0, 80),
          )
          pausedRef.current = true
          setPaused(true)
          return
        }

        if (data.status === 'not_found') {
          playErrorBuzzer()
          speakScanMessage(data.tts ?? '비정상입니다')
          const abnormal: ScanQueueItem = {
            id: itemId,
            trackingNumber: normalized,
            status: 'not_found',
            message: data.message,
          }
          setResult({ ...data, trackingNumber: normalized })
          syncQueue([abnormal, ...queueRef.current.filter((item) => item.id !== itemId)].slice(0, 80))
          pausedRef.current = true
          setPaused(true)
          return
        }

        if (data.status === 'ok' || data.status === 'duplicate') {
          const confirmedItem: ScanQueueItem = {
            id: itemId,
            trackingNumber: data.trackingNumber ?? normalized,
            status: data.status,
            message: data.message,
            recipientName: data.order?.recipientName,
          }
          const nextResult: ScanResult = {
            ...data,
            trackingNumber: data.trackingNumber ?? normalized,
          }
          if (data.status === 'ok') {
            scannedRef.current.add(normalized)
            const cached = cacheRef.current.get(normalized)
            if (cached) cacheRef.current.set(normalized, { ...cached, shippedToday: true })
            setTodayCount((count) => count + 1)
            setReadyPendingCount((count) => count + 1)
          }
          syncQueue(
            [confirmedItem, ...queueRef.current.filter((item) => item.id !== itemId)].slice(0, 80),
          )
          setResult(nextResult)
          speakScanMessage(data.tts ?? data.message)
        }
      } catch {
        playErrorBuzzer()
        speakScanMessage('오류입니다')
        const errorResult: ScanResult = {
          status: 'not_found',
          message: '네트워크 오류',
          tts: '오류입니다',
          trackingNumber: normalized,
        }
        setResult(errorResult)
        syncQueue(
          [
            {
              id: itemId,
              trackingNumber: normalized,
              status: 'not_found' as const,
              message: '네트워크 오류',
            },
            ...queueRef.current.filter((item) => item.id !== itemId),
          ].slice(0, 80),
        )
        pausedRef.current = true
        setPaused(true)
      } finally {
        setBackgroundCount((count) => Math.max(0, count - 1))
        refocus()
      }
    },
    [refocus, syncQueue],
  )

  const enqueueScan = useCallback(
    (rawValue: string) => {
      unlockScanAudio()
      const normalized = normalizeTrackingNumber(rawValue)
      if (!normalized || pausedRef.current || !cacheReady) return

      const id = nextIdRef.current
      nextIdRef.current += 1
      setInputValue('')

      // Always verify with server BEFORE confirming "정상입니다" or incrementing todayCount,
      // so orders cancelled or held after page load are NEVER falsely spoken as "정상입니다".
      const pendingItem: ScanQueueItem = {
        id,
        trackingNumber: normalized,
        status: 'processing',
        message: '취소·출고 상태 확인 중...',
      }
      syncQueue([pendingItem, ...queueRef.current].slice(0, 80))
      void persistScan(rawValue.trim(), normalized, id)
    },
    [cacheReady, persistScan, syncQueue],
  )

  const handleContinue = useCallback(() => {
    unlockScanAudio()
    pausedRef.current = false
    setPaused(false)
    refocus()
  }, [refocus])

  const handleClearCompleted = useCallback(() => {
    const active = queueRef.current.filter(
      (item) => item.status === 'not_found' || item.status === 'blocked',
    )
    syncQueue(active)
    refocus()
  }, [refocus, syncQueue])

  const handleLogisticsKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    unlockScanAudio()
    if (e.key === 'Enter') {
      e.preventDefault()
      enqueueScan(inputValue)
    }
  }

  const pendingCount = backgroundCount
  const blockedOrAbnormalCount = queue.filter(
    (item) => item.status === 'not_found' || item.status === 'blocked',
  ).length
  const completedCount = queue.filter((item) => item.status === 'ok').length

  const containerThemeClass =
    mode === 'logistics'
      ? result
        ? LOGISTICS_STATUS_STYLE[result.status]
        : 'bg-slate-900'
      : 'bg-slate-900'

  return (
    <div
      className={`flex min-h-[calc(100vh-8rem)] min-w-0 flex-col overflow-x-hidden rounded-xl transition-colors duration-300 ${containerThemeClass}`}
      onPointerDown={handleFirstGesture}
      onClick={() => {
        handleFirstGesture()
        if (mode === 'logistics') logisticsInputRef.current?.focus()
      }}
    >
      {/* Top Mode Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/15 px-6 pt-5 pb-4">
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="스캔 모드 전환">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'logistics'}
            onClick={(e) => {
              e.stopPropagation()
              unlockScanAudio()
              setMode('logistics')
            }}
            className={`rounded-lg px-4 py-2.5 text-sm font-bold transition-all ${
              mode === 'logistics'
                ? 'bg-white text-slate-900 shadow-md'
                : 'bg-white/10 text-white/80 hover:bg-white/20'
            }`}
          >
            물류 출고 스캔
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'reprint_queue'}
            onClick={(e) => {
              e.stopPropagation()
              unlockScanAudio()
              setMode('reprint_queue')
            }}
            className={`flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold transition-all ${
              mode === 'reprint_queue'
                ? 'bg-emerald-400 text-slate-950 shadow-md'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            <span>미발송 입고대기 · 재출력 대기열</span>
            <span
              data-testid="today-reprint-count-badge"
              className={`rounded-full px-2 py-0.5 text-xs font-extrabold tabular-nums ${
                todayReprintMatchCount > 0
                  ? 'bg-emerald-950 text-emerald-200'
                  : mode === 'reprint_queue'
                    ? 'bg-slate-900/15 text-slate-900'
                    : 'bg-white/20 text-white'
              }`}
            >
              당일입고 {todayReprintMatchCount}건
            </span>
          </button>
        </div>

        {mode === 'logistics' && (
          <div className="flex items-center gap-4">
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  void handleUpload()
                }}
                disabled={uploading || backgroundCount > 0 || paused}
                className="rounded-lg bg-white/20 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-white/30 disabled:opacity-50"
              >
                {uploading
                  ? '전송 중...'
                  : readyPendingCount > 0
                    ? `출고준비 미전송 일괄 전송 (${readyPendingCount}건)`
                    : '오늘 출고분 전송'}
              </button>
              {uploadResult && (
                <div
                  className={`text-xs font-medium ${
                    uploadResult.failed > 0 ? 'text-amber-300' : 'text-green-300'
                  }`}
                >
                  {uploadResult.uploaded}건 전송 / {uploadResult.failed}건 실패
                </div>
              )}
            </div>
            <div className="text-right">
              <div className="text-xs text-white/60">오늘 처리</div>
              <div className="text-3xl font-bold tabular-nums text-white">
                {todayCount}
                <span className="ml-1 text-base font-normal">건</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ═══════════════════════════════════════════════════════════════════
          MODE 1: 물류 출고 스캔
          ═══════════════════════════════════════════════════════════════════ */}
      {mode === 'logistics' && (
        <>
          {/* Full-width red hard-block banner when paused on cancelled/blocked or abnormal waybill */}
          {paused && result?.status === 'blocked' && (
            <div
              role="alert"
              data-testid="cancel-blocked-banner"
              className="mx-6 mt-5 rounded-2xl border-4 border-yellow-300 bg-red-600 p-6 text-white shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-yellow-300 px-3 py-1 text-sm font-black text-red-950">
                      출고 절대 금지
                    </span>
                    {result.errorCode === 'PARTIAL_CANCEL_BLOCKED' && (
                      <span
                        data-testid="partial-cancel-badge"
                        className="rounded-md bg-white px-3 py-1 text-sm font-black text-red-700"
                      >
                        [부분취소 합포장 — 합포장 내 취소건 포함]
                      </span>
                    )}
                    {result.recallTypeLabel && result.errorCode !== 'PARTIAL_CANCEL_BLOCKED' && (
                      <span className="rounded-md bg-red-950/80 px-3 py-1 text-sm font-bold text-red-100">
                        {result.recallTypeLabel}
                      </span>
                    )}
                  </div>
                  <div className="text-2xl font-black tracking-tight sm:text-3xl">
                    {result.actionInstruction
                      || '출고 금지 (취소건) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!'}
                  </div>
                  <div className="font-mono text-2xl font-bold text-yellow-200">
                    운송장: {result.trackingNumber}
                    {result.carrierName ? ` (${result.carrierName})` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleContinue}
                  className="shrink-0 rounded-xl bg-white px-6 py-4 text-lg font-black text-red-700 shadow-lg hover:bg-red-50"
                >
                  확인 후 계속
                </button>
              </div>

              {result.blockedOrders && result.blockedOrders.length > 0 && (
                <div className="mt-4">
                  <div className="mb-1.5 text-xs font-bold uppercase tracking-wider text-yellow-200">
                    차단된 취소·보류 주문 ({result.blockedOrders.length}건)
                  </div>
                  <OrderItemsList orders={result.blockedOrders} />
                </div>
              )}

              {result.remainingNormalOrders && result.remainingNormalOrders.length > 0 && (
                <div className="mt-4 rounded-xl border-2 border-amber-300 bg-amber-950/50 p-3">
                  <div className="mb-1.5 text-xs font-bold text-amber-200">
                    합포장 내 잔여 정상 품목 (사무실 회수 후 새 송장 재출력 필요 · {result.remainingNormalOrders.length}건)
                  </div>
                  <OrderItemsList orders={result.remainingNormalOrders} />
                </div>
              )}
            </div>
          )}

          {paused && result?.status !== 'blocked' && (
            <div
              role="alert"
              className="mx-6 mt-5 rounded-xl border-2 border-red-300 bg-red-600 px-6 py-4 text-white shadow-lg"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-2xl font-bold">비정상 송장 발견</div>
                  <div className="mt-1 font-mono text-xl">{result?.trackingNumber}</div>
                  <div className="mt-1 text-sm text-white/90">
                    {result?.message || '확인 후 계속 버튼을 눌러야 다음 스캔 처리가 이어집니다.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleContinue}
                  className="shrink-0 rounded-lg bg-white px-5 py-3 text-base font-bold text-red-700 hover:bg-red-50"
                >
                  확인 후 계속
                </button>
              </div>
            </div>
          )}

          {/* Logistics Scan Input */}
          <div className="flex flex-1 flex-col items-center justify-center gap-6 px-8 py-8">
            <div className="w-full max-w-xl">
              <label className="mb-2 block text-center text-sm font-semibold text-white/80">
                물류 출고 운송장번호 SCAN
              </label>
              <input
                ref={logisticsInputRef}
                type="text"
                aria-label="물류 출고 운송장번호 입력"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleLogisticsKeyDown}
                disabled={paused || !cacheReady}
                placeholder={
                  !cacheReady
                    ? '송장 목록을 불러오는 중입니다'
                    : paused
                      ? '경고 확인 후 [확인 후 계속] 버튼을 눌러주세요'
                      : '물류 바코드를 스캔하거나 입력 후 Enter'
                }
                className="w-full rounded-xl border-2 border-white/30 bg-white/10 px-6 py-5 text-center font-mono text-2xl tracking-widest text-white placeholder:text-white/35 focus:border-white focus:outline-none disabled:opacity-50"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
              <div className="mt-3 grid grid-cols-4 gap-2 text-center text-sm text-white">
                <div className="rounded bg-white/10 px-2 py-2">
                  송장목록 <strong>{cacheCount}</strong>
                </div>
                <div className="rounded bg-white/10 px-2 py-2">
                  확인중 <strong>{pendingCount}</strong>
                </div>
                <div className="rounded bg-green-600/40 px-2 py-2">
                  정상 <strong data-testid="completed-scan-count">{completedCount}</strong>
                </div>
                <div className="rounded bg-red-600/60 px-2 py-2">
                  차단/비정상 <strong>{blockedOrAbnormalCount}</strong>
                </div>
              </div>
            </div>

            {/* Result display */}
            {result && result.status !== 'blocked' && (
              <div className="w-full max-w-xl rounded-xl bg-white/10 p-6 text-white">
                <div className="mb-3 text-center text-4xl font-bold">
                  {LOGISTICS_STATUS_LABEL[result.status]}
                </div>
                <div className="text-center font-mono text-2xl tracking-wider">
                  {result.trackingNumber}
                </div>

                {result.status === 'ok' && result.order && (
                  <div className="mt-4 space-y-1 text-center text-lg">
                    <div className="font-semibold">{result.order.recipientName}</div>
                    {result.items?.map((item, i) => (
                      <div key={i} className="text-white/85">
                        <span data-no-translate>{item.productName}</span> × {item.quantity}
                      </div>
                    ))}
                    <div className="mt-2 text-sm text-white/60">
                      {result.carrierName} · {result.order.marketplaceId} ·{' '}
                      {result.order.marketplaceOrderId}
                    </div>
                  </div>
                )}

                {result.status === 'duplicate' && (
                  <div className="mt-3 text-center text-lg text-white/90">
                    {result.alreadyShipped
                      ? result.message || '이미 출고(송장 전송) 완료된 주문입니다'
                      : '오늘 이미 출고 처리된 운송장입니다'}
                  </div>
                )}

                {result.status === 'not_found' && (
                  <div className="mt-3 text-center text-lg text-white/90">
                    {result.message || '시스템에 등록되지 않은 운송장번호입니다'}
                  </div>
                )}
              </div>
            )}

            {!cacheReady && (
              <div className="animate-pulse text-lg text-white/70">송장 목록 불러오는 중...</div>
            )}
          </div>

          {/* Recent Logistics Scans */}
          {queue.length > 0 && (
            <div className="px-8 pb-6" onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex items-center justify-between">
                <div className="text-sm text-white/60">최근 스캔</div>
                <button
                  type="button"
                  onClick={handleClearCompleted}
                  className="rounded bg-white/10 px-3 py-1 text-xs font-medium text-white hover:bg-white/20"
                >
                  완료목록 정리
                </button>
              </div>
              <div className="grid max-h-48 grid-cols-1 gap-2 overflow-y-auto md:grid-cols-2 xl:grid-cols-3">
                {queue.slice(0, 30).map((h) => (
                  <div
                    key={h.id}
                    className={`rounded-lg px-3 py-2 text-sm text-white ${
                      h.status === 'ok'
                        ? 'bg-green-600/50'
                        : h.status === 'duplicate'
                          ? 'bg-amber-600/50'
                          : h.status === 'blocked'
                            ? 'border-2 border-yellow-300 bg-red-600 font-bold'
                            : h.status === 'not_found'
                              ? 'border border-red-200 bg-red-700 font-bold'
                              : h.status === 'processing'
                                ? 'bg-blue-600/50'
                                : 'bg-white/10'
                    }`}
                  >
                    <span className="font-mono">{h.trackingNumber}</span>
                    <span className="ml-2">
                      {h.status === 'queued'
                        ? '대기'
                        : h.status === 'processing'
                          ? '확인중'
                          : h.status === 'ok'
                            ? '정상'
                            : h.status === 'duplicate'
                              ? '중복'
                              : h.status === 'blocked'
                                ? h.errorCode === 'PARTIAL_CANCEL_BLOCKED'
                                  ? '부분취소 차단'
                                  : '취소 차단'
                                : '비정상'}
                    </span>
                    {h.recipientName && <span className="ml-2 text-white/80">{h.recipientName}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          MODE 2: 미발송 입고대기 · 재출력 대기열 (전산 재고 반영 전 FIFO)
          ═══════════════════════════════════════════════════════════════════ */}
      {mode === 'reprint_queue' && (
        <InboundReprintQueueTab
          initialDate={initialReprintDate}
          onTodayCountChange={setTodayReprintMatchCount}
        />
      )}
    </div>
  )
}
