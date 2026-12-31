'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import Link from 'next/link'
import {
  playErrorBuzzer,
  playSuccessChime,
  speakScanMessage,
  triggerCancelBlockedAlert,
  unlockScanAudio,
} from '@/lib/shipping/scan-audio'
import type {
  CancelFollowupStatus,
  CancelledWaybillRecallListItem,
  OfficeRecallScanResult,
  WaybillBlockErrorCode,
  WaybillOrderSummary,
  WaybillRecallStatus,
  WaybillRecallType,
} from '@/lib/shipping/cancelled-waybill-recall'

import { InboundReprintQueueTab } from '@/components/shipping/inbound-reprint-queue-tab'

type ScanMode = 'logistics' | 'office_recall' | 'reprint_queue'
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

function formatKstTime(iso: string | null | undefined, withDate = false): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    ...(withDate ? { month: '2-digit', day: '2-digit' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d)
}

function CancelFollowupBadge({
  label,
  status,
  at,
  error,
}: {
  label: string
  status?: CancelFollowupStatus
  at?: string | null
  error?: string | null
}) {
  const effective: CancelFollowupStatus = status ?? 'pending'
  const statusText =
    effective === 'completed'
      ? `완료${at ? ` (${formatKstTime(at)})` : ''}`
      : effective === 'in_progress'
        ? '진행중'
        : effective === 'failed'
          ? '실패'
          : effective === 'not_applicable'
            ? '해당없음'
            : '대기'
  const styleClass =
    effective === 'completed'
      ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100'
      : effective === 'in_progress'
        ? 'border-sky-300/60 bg-sky-500/25 text-sky-100'
        : effective === 'failed'
          ? 'border-red-300/70 bg-red-600/40 text-red-100'
          : effective === 'not_applicable'
            ? 'border-white/20 bg-white/10 text-white/60'
            : 'border-amber-300/60 bg-amber-500/25 text-amber-100'

  return (
    <span
      title={error ? `${label} 실패 사유: ${error}` : undefined}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${styleClass}`}
    >
      <span>{label}:</span>
      <span>{statusText}</span>
    </span>
  )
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

const MANUAL_MARKETPLACE_OPTIONS = [
  { value: 'ownerclan', label: '오너클랜' },
  { value: 'ssgmall', label: 'SSG.COM (신세계몰)' },
  { value: 'ably', label: '에이블리' },
  { value: 'coupang', label: '쿠팡' },
  { value: 'funtastic-b2b', label: '펀타스틱B2B' },
  { value: 'naver', label: '네이버 스마트스토어' },
  { value: 'domeggook', label: '도매꾹' },
  { value: 'domesin', label: '도매의신' },
  { value: 'onchannel', label: '온채널' },
  { value: 'ohouse', label: '오늘의집' },
  { value: 'elevenst', label: '11번가' },
  { value: 'hyundai-hmall', label: '현대홈쇼핑' },
  { value: 'cjonestyle', label: 'CJ온스타일' },
  { value: 'zigzag', label: '지그재그' },
  { value: 'banana-b2b', label: '바나나B2B' },
  { value: 'toss-shopping', label: '토스쇼핑' },
  { value: 'always', label: '올웨이즈' },
] as const

export default function ScanPage() {
  const logisticsInputRef = useRef<HTMLInputElement>(null)
  const officeInputRef = useRef<HTMLInputElement>(null)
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

  // Office 2-stage recall/discard state
  const [officeInputValue, setOfficeInputValue] = useState('')
  const [officeSubmitting, setOfficeSubmitting] = useState(false)
  const [officeResult, setOfficeResult] = useState<OfficeRecallScanResult | null>(null)
  const [recallLoading, setRecallLoading] = useState(false)
  const [pendingRecalls, setPendingRecalls] = useState<CancelledWaybillRecallListItem[]>([])
  const [completedRecalls, setCompletedRecalls] = useState<CancelledWaybillRecallListItem[]>([])
  const [pendingRecallCount, setPendingRecallCount] = useState(0)
  const [todayReprintMatchCount, setTodayReprintMatchCount] = useState(0)
  const [forceSoldoutToggle, setForceSoldoutToggle] = useState(false)
  const [recallListTab, setRecallListTab] = useState<'pending' | 'completed'>('pending')
  const [showManualForm, setShowManualForm] = useState(false)
  const [manualSubmitting, setManualSubmitting] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)
  const [manualSuccess, setManualSuccess] = useState<string | null>(null)
  const [manualTracking, setManualTracking] = useState('')
  const [manualMarketplace, setManualMarketplace] = useState('ownerclan')
  const [manualOrderId, setManualOrderId] = useState('')
  const [manualProductName, setManualProductName] = useState('')
  const [manualOptionName, setManualOptionName] = useState('')
  const [manualQuantity, setManualQuantity] = useState('1')
  const [manualCancelStatus, setManualCancelStatus] = useState<'cancel_requested' | 'cancelled'>('cancel_requested')
  const [manualReason, setManualReason] = useState('사방넷 선출력 취소송장 — 사무실 회수 대상')
  const [followupUpdatingKey, setFollowupUpdatingKey] = useState<string | null>(null)
  const [followupActionError, setFollowupActionError] = useState<string | null>(null)

  const syncQueue = useCallback((next: ScanQueueItem[]) => {
    queueRef.current = next
    setQueue(next)
  }, [])

  const refocus = useCallback(() => {
    setTimeout(() => {
      if (mode === 'logistics') {
        logisticsInputRef.current?.focus()
      } else {
        officeInputRef.current?.focus()
      }
    }, 60)
  }, [mode])

  const handleFirstGesture = useCallback(() => {
    unlockScanAudio()
  }, [])

  const loadRecalls = useCallback(async () => {
    setRecallLoading(true)
    try {
      const res = await fetch('/api/shipping/scan/recall', { method: 'GET', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        pendingCount?: number
        pending?: CancelledWaybillRecallListItem[]
        completed?: CancelledWaybillRecallListItem[]
      }
      setPendingRecalls(data.pending ?? [])
      setCompletedRecalls(data.completed ?? [])
      setPendingRecallCount(data.pendingCount ?? (data.pending?.length ?? 0))
    } catch {
      // Non-fatal background refresh error
    } finally {
      setRecallLoading(false)
    }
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
    } else if (tab === 'office_recall' || tab === 'recall') {
      setMode('office_recall')
    }
  }, [])

  useEffect(() => {
    refocus()
  }, [mode, refocus])

  useEffect(() => {
    let cancelled = false

    async function loadInitialData() {
      try {
        const [scanRes] = await Promise.all([
          fetch('/api/shipping/scan', { method: 'GET', cache: 'no-store' }),
          loadRecalls(),
        ])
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
  }, [loadRecalls, refocus])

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
          void loadRecalls()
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
    [loadRecalls, refocus, syncQueue],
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

  const submitOfficeRecallScan = useCallback(
    async (rawTracking: string, options?: { forceSoldoutRecall?: boolean }) => {
      unlockScanAudio()
      const trimmed = rawTracking.trim()
      if (!trimmed || officeSubmitting) return

      const shouldForceSoldout = options?.forceSoldoutRecall ?? forceSoldoutToggle
      setOfficeSubmitting(true)
      setOfficeInputValue('')
      try {
        const res = await fetch('/api/shipping/scan/recall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            trackingNumber: trimmed,
            forceSoldoutRecall: shouldForceSoldout,
          }),
        })
        const data = (await res.json()) as OfficeRecallScanResult
        setOfficeResult(data)

        if (data.outcome === 'normal_order_rejected') {
          playErrorBuzzer()
          speakScanMessage(data.ttsText || '정상 주문 송장입니다. 폐기하지 마세요')
        } else if (
          data.outcome === 'recalled_full'
          || data.outcome === 'recalled_partial_combined'
          || data.outcome === 'recalled_soldout_unshipped'
        ) {
          playSuccessChime()
          speakScanMessage(data.ttsText)
          await Promise.all([loadRecalls(), loadReprintCount()])
        } else if (data.outcome === 'already_recalled') {
          speakScanMessage(data.ttsText || '이미 회수 확인이 완료된 송장입니다')
        } else {
          playErrorBuzzer()
          speakScanMessage(data.ttsText || '오류입니다')
        }
      } catch {
        playErrorBuzzer()
        speakScanMessage('오류입니다')
        setOfficeResult({
          outcome: 'not_found',
          trackingNumber: trimmed,
          normalizedTrackingNumber: normalizeTrackingNumber(trimmed),
          bannerTitle: '네트워크 오류',
          message: '회수 확인 요청 중 네트워크 오류가 발생했습니다.',
          ttsText: '오류입니다',
          blockedOrders: [],
          remainingNormalOrders: [],
        })
      } finally {
        setOfficeSubmitting(false)
        setTimeout(() => officeInputRef.current?.focus(), 60)
      }
    },
    [forceSoldoutToggle, loadRecalls, loadReprintCount, officeSubmitting],
  )

  const handleOfficeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    unlockScanAudio()
    if (e.key === 'Enter') {
      e.preventDefault()
      void submitOfficeRecallScan(officeInputValue)
    }
  }

  const handleMarkCancelFollowupComplete = useCallback(
    async (trackingNumber: string, channel: 'sabangnet' | 'mall') => {
      unlockScanAudio()
      const norm = normalizeTrackingNumber(trackingNumber)
      const actionKey = `${norm}:${channel}`
      if (followupUpdatingKey) return
      setFollowupUpdatingKey(actionKey)
      setFollowupActionError(null)
      try {
        const body =
          channel === 'sabangnet'
            ? { trackingNumber, sabangnetCancelStatus: 'completed' }
            : { trackingNumber, mallCancelStatus: 'completed' }
        const res = await fetch('/api/bot/shipping/blocked-waybills/cancel-result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        const json = (await res.json()) as {
          ok?: boolean
          error?: string
          results?: Array<{
            message?: string
            followup?: {
              sabangnetCancelStatus: CancelFollowupStatus
              sabangnetCancelledAt: string | null
              sabangnetCancelError: string | null
              mallCancelStatus: CancelFollowupStatus
              mallCancelApprovedAt: string | null
              mallCancelError: string | null
              cjCancelStatus: CancelFollowupStatus
              cjCancelledAt: string | null
              cancelFollowupError: string | null
              cancelFollowupNote: string | null
            } | null
          }>
        }
        if (!res.ok || !json.ok) {
          setFollowupActionError(
            json.error || json.results?.[0]?.message || '후속 취소 상태 업데이트에 실패했습니다.',
          )
          return
        }
        const updatedFollowup = json.results?.[0]?.followup
        if (updatedFollowup) {
          setOfficeResult((prev) =>
            prev && prev.normalizedTrackingNumber === norm
              ? {
                  ...prev,
                  sabangnetCancelStatus: updatedFollowup.sabangnetCancelStatus,
                  sabangnetCancelledAt: updatedFollowup.sabangnetCancelledAt,
                  sabangnetCancelError: updatedFollowup.sabangnetCancelError,
                  mallCancelStatus: updatedFollowup.mallCancelStatus,
                  mallCancelApprovedAt: updatedFollowup.mallCancelApprovedAt,
                  mallCancelError: updatedFollowup.mallCancelError,
                  cjCancelStatus: updatedFollowup.cjCancelStatus,
                  cjCancelledAt: updatedFollowup.cjCancelledAt,
                  cancelFollowupError: updatedFollowup.cancelFollowupError,
                  cancelFollowupNote: updatedFollowup.cancelFollowupNote,
                }
              : prev,
          )
        }
        await loadRecalls()
      } catch {
        setFollowupActionError('후속 취소 상태 업데이트 중 네트워크 오류가 발생했습니다.')
      } finally {
        setFollowupUpdatingKey(null)
      }
    },
    [followupUpdatingKey, loadRecalls],
  )

  const handleManualPreprintSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    unlockScanAudio()
    const trimmedTracking = manualTracking.trim()
    if (!trimmedTracking) {
      setManualError('운송장번호를 입력해주세요.')
      return
    }
    setManualSubmitting(true)
    setManualError(null)
    setManualSuccess(null)
    try {
      const qty = Math.max(1, Number.parseInt(manualQuantity, 10) || 1)
      const res = await fetch('/api/bot/shipping/blocked-waybills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackingNumber: trimmedTracking,
          marketplace: manualMarketplace,
          marketplaceOrderId: manualOrderId.trim() || undefined,
          productName: manualProductName.trim() || undefined,
          optionName: manualOptionName.trim() || undefined,
          quantity: qty,
          cancelStatus: manualCancelStatus,
          reason: manualReason.trim() || '사방넷 선출력 취소송장 — 사무실 회수 대상',
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setManualError(data.error || data.results?.[0]?.message || '등록에 실패했습니다.')
        return
      }
      const firstResult = data.results?.[0]
      setManualSuccess(
        firstResult?.status === 'preserved_recalled'
          ? `운송장 ${trimmedTracking}: 이미 회수·폐기 완료된 송장입니다.`
          : `운송장 ${trimmedTracking}이(가) 물류 스캔 차단 및 미회수 목록에 등록되었습니다.`,
      )
      setManualTracking('')
      setManualOrderId('')
      setManualProductName('')
      setManualOptionName('')
      setManualQuantity('1')
      await loadRecalls()
    } catch {
      setManualError('등록 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setManualSubmitting(false)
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
      : mode === 'reprint_queue'
        ? 'bg-slate-900'
        : officeResult?.outcome === 'normal_order_rejected'
          ? 'bg-red-900'
          : 'bg-indigo-950'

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
            aria-selected={mode === 'office_recall'}
            onClick={(e) => {
              e.stopPropagation()
              unlockScanAudio()
              setMode('office_recall')
              void loadRecalls()
            }}
            className={`flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold transition-all ${
              mode === 'office_recall'
                ? 'bg-amber-300 text-slate-950 shadow-md'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            <span>사무실 회수·폐기 스캔</span>
            <span
              data-testid="unrecalled-count-badge"
              className={`rounded-full px-2 py-0.5 text-xs font-extrabold tabular-nums ${
                pendingRecallCount > 0
                  ? 'bg-red-600 text-white'
                  : mode === 'office_recall'
                    ? 'bg-slate-900/15 text-slate-900'
                    : 'bg-white/20 text-white'
              }`}
            >
              미회수 {pendingRecallCount}건
            </span>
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
          <Link
            href="/shipping/office-recall"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/50 bg-amber-400/20 px-3.5 py-2.5 text-sm font-bold text-amber-100 transition-all hover:bg-amber-400/30"
          >
            <span>회수송장 스캔·폐기 전용 화면 열기 ↗</span>
          </Link>
        </div>

        {mode === 'logistics' ? (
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
        ) : (
          <div className="flex items-center gap-3 text-right text-white">
            <div className="rounded-lg bg-white/10 px-3 py-1.5 text-xs text-indigo-100">
              사무실 2단계 회수 검증 모드 (출고 처리 안 함)
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void loadRecalls()
              }}
              disabled={recallLoading}
              className="rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold text-white hover:bg-white/25 disabled:opacity-50"
            >
              {recallLoading ? '새로고침 중...' : '목록 새로고침'}
            </button>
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
          MODE 2: 사무실 취소송장 회수·폐기 스캔 (2단계 검증)
          ═══════════════════════════════════════════════════════════════════ */}
      {mode === 'office_recall' && (
        <div
          className="flex flex-1 flex-col gap-6 px-6 py-6 text-white"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Office Barcode Scan Box */}
          <div className="mx-auto w-full max-w-3xl rounded-2xl border-2 border-amber-300/60 bg-indigo-900/70 p-6 shadow-xl">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xl font-bold text-amber-200">
                  사무실 취소송장 회수·폐기 바코드 확인
                </h2>
                <p className="mt-0.5 text-xs text-indigo-200">
                  물류 현장에서 올려보낸 취소 송장을 사무실에서 다시 스캔하여 제품·송장 회수를 확인한 뒤 폐기하세요.
                </p>
              </div>
              <span className="rounded-lg bg-red-600/90 px-3 py-1.5 text-sm font-extrabold">
                미회수 {pendingRecallCount}건
              </span>
            </div>

            <div className="flex gap-2">
              <input
                ref={officeInputRef}
                type="text"
                aria-label="사무실 회수·폐기 송장번호 입력"
                value={officeInputValue}
                onChange={(e) => setOfficeInputValue(e.target.value)}
                onKeyDown={handleOfficeKeyDown}
                disabled={officeSubmitting}
                placeholder="사무실 회수·폐기 확인용 취소 송장 바코드를 스캔하세요 (Enter)"
                className="flex-1 rounded-xl border-2 border-amber-300/70 bg-black/30 px-5 py-4 font-mono text-xl tracking-wider text-white placeholder:text-indigo-200/50 focus:border-amber-300 focus:outline-none disabled:opacity-50"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
              <button
                type="button"
                onClick={() => void submitOfficeRecallScan(officeInputValue)}
                disabled={officeSubmitting || !officeInputValue.trim()}
                className="shrink-0 rounded-xl bg-amber-300 px-5 py-4 text-base font-extrabold text-slate-950 hover:bg-amber-200 disabled:opacity-50"
              >
                {officeSubmitting ? '확인 중...' : '회수 확인'}
              </button>
            </div>

            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white">
                <input
                  type="checkbox"
                  checked={forceSoldoutToggle}
                  onChange={(e) => setForceSoldoutToggle(e.target.checked)}
                  className="h-4 w-4 accent-amber-300"
                />
                <span>품절 미발송 강제 회수 모드 (스캔 즉시 폐기 기록 + 입고대기 재출력 큐 등록)</span>
              </label>
              <span className="text-xs text-indigo-200">
                취소 송장 · 품절 미발송 송장 모두 찍은 즉시 종이 송장은 파쇄(폐기)하세요.
              </span>
            </div>

            {/* Office Scan Feedback Banner */}
            {officeResult && (
              <div
                role="alert"
                data-testid="office-recall-result"
                className={`mt-5 rounded-2xl border-2 p-5 shadow-lg ${
                  officeResult.outcome === 'recalled_full'
                    ? 'border-emerald-300 bg-emerald-700/90'
                    : officeResult.outcome === 'recalled_soldout_unshipped'
                      ? 'border-teal-300 bg-teal-700/95'
                      : officeResult.outcome === 'recalled_partial_combined'
                        ? 'border-amber-300 bg-amber-700/90'
                        : officeResult.outcome === 'normal_order_rejected'
                          ? 'border-yellow-300 bg-red-600'
                          : officeResult.outcome === 'already_recalled'
                            ? 'border-sky-300 bg-sky-800/80'
                            : 'border-red-300 bg-red-800/90'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="text-xl font-black sm:text-2xl">{officeResult.bannerTitle}</div>
                    {officeResult.cancelApprovalReady && (
                      <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-extrabold text-emerald-900">
                        쇼핑몰 취소 승인 가능
                      </span>
                    )}
                    {officeResult.outcome === 'recalled_soldout_unshipped' && (
                      <span className="rounded-full bg-yellow-300 px-2.5 py-0.5 text-xs font-extrabold text-slate-950">
                        입고대기 재출력 큐 자동 등록됨
                      </span>
                    )}
                  </div>
                  <span className="rounded-md bg-black/30 px-3 py-1 font-mono text-sm font-bold">
                    {officeResult.trackingNumber}
                  </span>
                </div>
                {officeResult.message !== officeResult.bannerTitle && (
                  <p className="mt-1.5 text-sm font-semibold text-white/95">{officeResult.message}</p>
                )}

                {(officeResult.outcome === 'recalled_full'
                  || officeResult.outcome === 'recalled_partial_combined'
                  || (officeResult.outcome === 'already_recalled' && officeResult.cancelApprovalReady)) && (
                  <div
                    data-testid="office-result-followup-badges"
                    className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/25 bg-black/25 px-3 py-2"
                  >
                    <CancelFollowupBadge
                      label="사방넷 취소"
                      status={officeResult.sabangnetCancelStatus}
                      at={officeResult.sabangnetCancelledAt}
                      error={officeResult.sabangnetCancelError}
                    />
                    <CancelFollowupBadge
                      label="쇼핑몰 취소승인"
                      status={officeResult.mallCancelStatus}
                      at={officeResult.mallCancelApprovedAt}
                      error={officeResult.mallCancelError}
                    />
                    {officeResult.sabangnetCancelStatus !== 'completed' && (
                      <button
                        type="button"
                        disabled={Boolean(followupUpdatingKey)}
                        onClick={() =>
                          void handleMarkCancelFollowupComplete(officeResult.trackingNumber, 'sabangnet')
                        }
                        className="rounded-md bg-white/90 px-2.5 py-1 text-[11px] font-extrabold text-slate-900 hover:bg-white disabled:opacity-50"
                      >
                        사방넷 취소 완료
                      </button>
                    )}
                    {officeResult.mallCancelStatus !== 'completed' && (
                      <button
                        type="button"
                        disabled={Boolean(followupUpdatingKey)}
                        onClick={() =>
                          void handleMarkCancelFollowupComplete(officeResult.trackingNumber, 'mall')
                        }
                        className="rounded-md bg-emerald-300 px-2.5 py-1 text-[11px] font-extrabold text-slate-950 hover:bg-emerald-200 disabled:opacity-50"
                      >
                        쇼핑몰 취소 완료
                      </button>
                    )}
                    {officeResult.cancelFollowupError && (
                      <span className="w-full text-[11px] font-semibold text-red-200">
                        오류: {officeResult.cancelFollowupError}
                      </span>
                    )}
                  </div>
                )}

                {officeResult.outcome === 'recalled_soldout_unshipped' && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {officeResult.matchedInboundEta && (
                      <span className="rounded-lg bg-black/30 px-3 py-1.5 text-xs font-bold text-yellow-200">
                        입고예정: {officeResult.matchedInboundEta.expectedDate} (
                        {officeResult.matchedInboundEta.sourceLabel} ·{' '}
                        {officeResult.matchedInboundEta.title})
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setMode('reprint_queue')}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-teal-950 hover:bg-teal-50"
                    >
                      미발송 입고대기 · 재출력 대기열 보기 →
                    </button>
                  </div>
                )}

                {officeResult.outcome === 'normal_order_rejected' && (
                  <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-yellow-200 bg-black/30 p-3">
                      <div className="text-sm font-extrabold text-yellow-100">
                        {officeResult.confirmPrompt || '일반 정상 주문입니다 — 품절 미발송 회수 처리할까요?'}
                      </div>
                      <button
                        type="button"
                        data-testid="force-soldout-confirm-btn"
                        disabled={officeSubmitting}
                        onClick={() =>
                          void submitOfficeRecallScan(officeResult.trackingNumber, {
                            forceSoldoutRecall: true,
                          })
                        }
                        className="rounded-lg bg-yellow-300 px-4 py-2 text-xs font-black text-slate-950 hover:bg-yellow-200 disabled:opacity-50"
                      >
                        품절 미발송 회수·폐기 확정
                      </button>
                    </div>
                    {officeResult.normalOrders && officeResult.normalOrders.length > 0 && (
                      <div>
                        <div className="mb-1 text-xs font-bold text-yellow-200">
                          정상 출고 대상 주문 (실제 품절 미발송이 아니면 절대 폐기 금지)
                        </div>
                        <OrderItemsList orders={officeResult.normalOrders} />
                      </div>
                    )}
                  </div>
                )}

                {officeResult.blockedOrders.length > 0 && (
                  <div className="mt-3">
                    <div className="mb-1 text-xs font-bold text-white/90">
                      회수 확인된 취소·보류 주문 ({officeResult.blockedOrders.length}건)
                    </div>
                    <OrderItemsList orders={officeResult.blockedOrders} />
                  </div>
                )}

                {officeResult.remainingNormalOrders.length > 0 && (
                  <div className="mt-4 rounded-xl border-2 border-yellow-200 bg-black/30 p-3">
                    <div className="mb-1.5 text-sm font-extrabold text-yellow-200">
                      새 송장 재출력 대상 — 잔여 정상 품목 ({officeResult.remainingNormalOrders.length}건)
                    </div>
                    <OrderItemsList orders={officeResult.remainingNormalOrders} />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Unrecalled / Completed Recall List */}
          <div className="rounded-2xl border border-white/15 bg-slate-950/60 p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRecallListTab('pending')}
                  className={`rounded-lg px-3.5 py-2 text-sm font-bold ${
                    recallListTab === 'pending'
                      ? 'bg-red-600 text-white'
                      : 'bg-white/10 text-white/75 hover:bg-white/20'
                  }`}
                >
                  미회수 취소송장 ({pendingRecalls.length}건)
                </button>
                <button
                  type="button"
                  onClick={() => setRecallListTab('completed')}
                  className={`rounded-lg px-3.5 py-2 text-sm font-bold ${
                    recallListTab === 'completed'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white/10 text-white/75 hover:bg-white/20'
                  }`}
                >
                  최근 회수·폐기 완료 ({completedRecalls.length}건)
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowManualForm((prev) => !prev)
                    setManualError(null)
                    setManualSuccess(null)
                  }}
                  className="rounded-lg border border-amber-300/60 bg-amber-400/20 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-400/30"
                >
                  {showManualForm ? '수동 등록 닫기' : '+ 선출력 취소송장 수동 등록'}
                </button>
                <div className="text-xs text-white/60">
                  물류 미스캔·사방넷 선출력 건도 자동 집계됩니다.
                </div>
              </div>
            </div>

            {showManualForm && (
              <form
                onSubmit={handleManualPreprintSubmit}
                data-testid="manual-preprint-form"
                className="mb-4 space-y-3 rounded-xl border border-amber-300/40 bg-indigo-950/90 p-4 text-xs"
              >
                <div className="flex items-center justify-between">
                  <div className="font-bold text-amber-200">
                    사방넷·외부 선출력 취소송장 직접 차단/회수 등록 (SaaS 원주문·송장 미등록 건 지원)
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="space-y-1">
                    <span className="text-white/75">운송장번호 *</span>
                    <input
                      type="text"
                      required
                      value={manualTracking}
                      onChange={(e) => setManualTracking(e.target.value)}
                      placeholder="예: 602367773612"
                      className="w-full rounded-md border border-white/20 bg-black/40 px-2.5 py-2 font-mono text-white placeholder:text-white/35 focus:border-amber-300 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-white/75">판매처 *</span>
                    <select
                      value={manualMarketplace}
                      onChange={(e) => setManualMarketplace(e.target.value)}
                      className="w-full rounded-md border border-white/20 bg-slate-900 px-2.5 py-2 text-white focus:border-amber-300 focus:outline-none"
                    >
                      {MANUAL_MARKETPLACE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-white/75">주문번호 (선택)</span>
                    <input
                      type="text"
                      value={manualOrderId}
                      onChange={(e) => setManualOrderId(e.target.value)}
                      placeholder="예: 2026123008453958480A"
                      className="w-full rounded-md border border-white/20 bg-black/40 px-2.5 py-2 font-mono text-white placeholder:text-white/35 focus:border-amber-300 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-white/75">취소 구분</span>
                    <select
                      value={manualCancelStatus}
                      onChange={(e) =>
                        setManualCancelStatus(e.target.value as 'cancel_requested' | 'cancelled')
                      }
                      className="w-full rounded-md border border-white/20 bg-slate-900 px-2.5 py-2 text-white focus:border-amber-300 focus:outline-none"
                    >
                      <option value="cancel_requested">취소요청 (선출력 차단)</option>
                      <option value="cancelled">취소완료</option>
                    </select>
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="text-white/75">상품명 (권장)</span>
                    <input
                      type="text"
                      value={manualProductName}
                      onChange={(e) => setManualProductName(e.target.value)}
                      placeholder="예: 컬린디 마사지 괄사 2종 SET"
                      className="w-full rounded-md border border-white/20 bg-black/40 px-2.5 py-2 text-white placeholder:text-white/35 focus:border-amber-300 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-white/75">옵션 (선택)</span>
                    <input
                      type="text"
                      value={manualOptionName}
                      onChange={(e) => setManualOptionName(e.target.value)}
                      placeholder="예: 베이지"
                      className="w-full rounded-md border border-white/20 bg-black/40 px-2.5 py-2 text-white placeholder:text-white/35 focus:border-amber-300 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-white/75">수량</span>
                    <input
                      type="number"
                      min={1}
                      value={manualQuantity}
                      onChange={(e) => setManualQuantity(e.target.value)}
                      className="w-full rounded-md border border-white/20 bg-black/40 px-2.5 py-2 font-mono text-white focus:border-amber-300 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 sm:col-span-2 lg:col-span-3">
                    <span className="text-white/75">사유 / 메모</span>
                    <input
                      type="text"
                      value={manualReason}
                      onChange={(e) => setManualReason(e.target.value)}
                      className="w-full rounded-md border border-white/20 bg-black/40 px-2.5 py-2 text-white focus:border-amber-300 focus:outline-none"
                    />
                  </label>
                  <div className="flex items-end">
                    <button
                      type="submit"
                      disabled={manualSubmitting}
                      className="w-full rounded-md bg-amber-300 px-3 py-2 font-extrabold text-slate-950 hover:bg-amber-200 disabled:opacity-50"
                    >
                      {manualSubmitting ? '등록 중...' : '차단·회수대상 등록'}
                    </button>
                  </div>
                </div>
                {manualError && <div className="font-semibold text-red-300">{manualError}</div>}
                {manualSuccess && (
                  <div className="font-semibold text-emerald-300">{manualSuccess}</div>
                )}
              </form>
            )}

            {recallListTab === 'pending' ? (
              pendingRecalls.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-white/5 py-10 text-center text-sm text-white/60">
                  미회수 취소송장이 없습니다.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-white/15 text-xs text-white/60">
                      <tr>
                        <th className="px-3 py-2.5">운송장번호</th>
                        <th className="px-3 py-2.5">구분</th>
                        <th className="px-3 py-2.5">판매처 · 주문번호</th>
                        <th className="px-3 py-2.5">상품 · 옵션 · 수량</th>
                        <th className="px-3 py-2.5">물류 차단스캔</th>
                        <th className="px-3 py-2.5">회수상태</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/10">
                      {pendingRecalls.map((row) => (
                        <tr key={row.normalizedTrackingNumber} className="hover:bg-white/5">
                          <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-amber-200">
                            <div>{row.trackingNumber}</div>
                            {row.carrierName && (
                              <div className="text-xs font-normal text-white/50">
                                {row.carrierName}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3">
                            <span
                              className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${
                                row.recallType === 'partial_cancel_combined'
                                  ? 'bg-amber-500/30 text-amber-200 ring-1 ring-amber-400/60'
                                  : row.recallType === 'manual_hold'
                                    ? 'bg-orange-500/30 text-orange-200 ring-1 ring-orange-400/60'
                                    : 'bg-red-500/30 text-red-200 ring-1 ring-red-400/60'
                              }`}
                            >
                              {row.recallTypeLabel}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-xs">
                            {row.blockedOrders.map((ord) => (
                              <div key={ord.orderId} className="mb-1">
                                <span className="font-semibold text-white">
                                  {ord.marketplaceName}
                                </span>
                                <span className="ml-1.5 font-mono text-white/75">
                                  {ord.marketplaceOrderId}
                                </span>
                                {ord.blockReason && (
                                  <div className="text-[11px] text-red-300">{ord.blockReason}</div>
                                )}
                              </div>
                            ))}
                          </td>
                          <td className="px-3 py-3 text-xs">
                            <div className="space-y-1">
                              {row.blockedOrders.flatMap((ord) =>
                                ord.items.map((item) => (
                                  <div key={item.orderItemId} className="text-white/90">
                                    <span data-no-translate>{item.productName}</span>
                                    {item.optionText && (
                                      <span className="ml-1 text-white/60">({item.optionText})</span>
                                    )}
                                    <span className="ml-1 font-mono font-bold text-red-300">
                                      ×{item.quantity}
                                    </span>
                                  </div>
                                )),
                              )}
                            </div>
                            {row.remainingNormalOrders.length > 0 && (
                              <div className="mt-2 rounded border border-amber-400/50 bg-amber-950/50 px-2 py-1.5 text-[11px] text-amber-200">
                                <div className="font-bold">잔여 정상 품목 (새 송장 재출력 대상):</div>
                                {row.remainingNormalOrders.flatMap((ord) =>
                                  ord.items.map((item) => (
                                    <div key={item.orderItemId}>
                                      <span data-no-translate>{item.productName}</span>
                                      {item.optionText ? ` (${item.optionText})` : ''} ×{item.quantity}{' '}
                                      <span className="font-mono text-amber-300/80">
                                        [{ord.marketplaceOrderId}]
                                      </span>
                                    </div>
                                  )),
                                )}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-xs">
                            {row.logisticsBlockedAt ? (
                              <span className="inline-flex items-center rounded-md bg-red-600/80 px-2 py-1 font-bold text-white">
                                물류 차단스캔 {formatKstTime(row.logisticsBlockedAt)}
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-md bg-white/10 px-2 py-1 text-white/70">
                                물류 미스캔
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-xs">
                            <span className="rounded-md bg-amber-400/20 px-2 py-1 font-semibold text-amber-200">
                              미회수(물류보유)
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : completedRecalls.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-white/5 py-10 text-center text-sm text-white/60">
                최근 회수·폐기 완료 내역이 없습니다.
              </div>
            ) : (
              <div className="overflow-x-auto">
                {followupActionError && (
                  <div className="mb-3 rounded-lg border border-red-400/50 bg-red-950/60 px-3 py-2 text-xs font-semibold text-red-200">
                    {followupActionError}
                  </div>
                )}
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-white/15 text-xs text-white/60">
                    <tr>
                      <th className="px-3 py-2.5">운송장번호</th>
                      <th className="px-3 py-2.5">구분</th>
                      <th className="px-3 py-2.5">취소 주문 · 상품</th>
                      <th className="px-3 py-2.5">물류 차단스캔</th>
                      <th className="px-3 py-2.5">회수·폐기 완료</th>
                      <th className="px-3 py-2.5">사방넷 · 쇼핑몰 후속 취소</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {completedRecalls.map((row) => {
                      const isCancelRow =
                        row.recallCategory !== 'soldout_unshipped'
                        && (row.cancelApprovalReady
                          || row.recallCategory === 'cancel'
                          || row.recallCategory === 'partial_cancel')
                      const sabKey = `${row.normalizedTrackingNumber}:sabangnet`
                      const mallKey = `${row.normalizedTrackingNumber}:mall`
                      return (
                        <tr key={row.normalizedTrackingNumber} className="hover:bg-white/5">
                          <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-emerald-300">
                            {row.trackingNumber}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-xs">
                            <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-semibold text-emerald-200">
                              {row.recallTypeLabel}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-xs">
                            {row.blockedOrders.map((ord) => (
                              <div key={ord.orderId} className="mb-1">
                                <span className="font-semibold">{ord.marketplaceName}</span>{' '}
                                <span className="font-mono text-white/70">
                                  {ord.marketplaceOrderId}
                                </span>
                                {ord.items.map((item) => (
                                  <div key={item.orderItemId} className="text-white/80">
                                    <span data-no-translate>{item.productName}</span>
                                    {item.optionText ? ` (${item.optionText})` : ''} ×{item.quantity}
                                  </div>
                                ))}
                              </div>
                            ))}
                            {row.remainingNormalOrders.length > 0 && (
                              <div className="mt-1 text-[11px] text-amber-200">
                                잔여 정상 품목:{' '}
                                {row.remainingNormalOrders
                                  .flatMap((o) =>
                                    o.items.map((i) => `${i.productName} ×${i.quantity}`),
                                  )
                                  .join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-xs text-white/75">
                            {row.logisticsBlockedAt
                              ? `물류 차단스캔 ${formatKstTime(row.logisticsBlockedAt, true)}`
                              : '물류 미스캔'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-xs">
                            <div className="font-semibold text-emerald-300">
                              회수·폐기 완료 ({formatKstTime(row.recalledAt, true)})
                            </div>
                            {row.recalledByLabel && (
                              <div className="text-white/60">{row.recalledByLabel}</div>
                            )}
                          </td>
                          <td className="px-3 py-3 text-xs">
                            {isCancelRow ? (
                              <div
                                data-testid={`followup-cell-${row.normalizedTrackingNumber}`}
                                className="space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <CancelFollowupBadge
                                    label="사방넷 취소"
                                    status={row.sabangnetCancelStatus}
                                    at={row.sabangnetCancelledAt}
                                    error={row.sabangnetCancelError}
                                  />
                                  <CancelFollowupBadge
                                    label="쇼핑몰 취소승인"
                                    status={row.mallCancelStatus}
                                    at={row.mallCancelApprovedAt}
                                    error={row.mallCancelError}
                                  />
                                </div>
                                {row.cancelFollowupError && (
                                  <div className="text-[11px] font-medium text-red-300">
                                    사유: {row.cancelFollowupError}
                                  </div>
                                )}
                                {(row.sabangnetCancelStatus !== 'completed'
                                  || row.mallCancelStatus !== 'completed') && (
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                    {row.sabangnetCancelStatus !== 'completed' && (
                                      <button
                                        type="button"
                                        disabled={Boolean(followupUpdatingKey)}
                                        onClick={() =>
                                          void handleMarkCancelFollowupComplete(
                                            row.trackingNumber,
                                            'sabangnet',
                                          )
                                        }
                                        className="rounded border border-white/25 bg-white/10 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-white/20 disabled:opacity-50"
                                      >
                                        {followupUpdatingKey === sabKey
                                          ? '저장 중...'
                                          : '사방넷 취소 완료'}
                                      </button>
                                    )}
                                    {row.mallCancelStatus !== 'completed' && (
                                      <button
                                        type="button"
                                        disabled={Boolean(followupUpdatingKey)}
                                        onClick={() =>
                                          void handleMarkCancelFollowupComplete(
                                            row.trackingNumber,
                                            'mall',
                                          )
                                        }
                                        className="rounded border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-100 hover:bg-emerald-500/35 disabled:opacity-50"
                                      >
                                        {followupUpdatingKey === mallKey
                                          ? '저장 중...'
                                          : '쇼핑몰 취소 완료'}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-white/50">품절·미발송 (재출력 대기)</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          MODE 3: 미발송 입고대기 · 재출력 대기열 (전산 재고 반영 전 FIFO)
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
