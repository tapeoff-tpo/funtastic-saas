'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  Video,
} from 'lucide-react'
import {
  playErrorBuzzer,
  playSuccessChime,
  speakScanMessage,
  unlockScanAudio,
} from '@/lib/shipping/scan-audio'
import type {
  ExchangeReturnClaimType,
  OfficeRecallHubItem,
  OfficeRecallHubSummary,
} from '@/lib/shipping/office-recall-hub'

const ISSUE_TAGS = [
  { code: 'damaged_defective', label: '실물 파손·불량 확인 (공장/택배 귀책 판정 필요)' },
  { code: 'used_or_missing_parts', label: '사용흔적 · 구성품 누락 · 박스 훼손 (환불 차감·거부 확인)' },
  { code: 'wrong_item_or_qty', label: '수량 불일치 · 타상품 오반품' },
  { code: 'fault_dispute', label: '고객 불량 주장 vs 물류 실물 정상 (반품배송비 귀책 분쟁 우려)' },
  { code: 'fee_manual_check', label: '반품배송비 직접 송금·차감 수동 확인 필요' },
  { code: 'other_issue', label: '기타 특이사항' },
] as const

type QueueSubTab = 'pending' | 'normal_remorse' | 'issue_hold' | 'completed'

function formatKstShort(iso: string | null | undefined): string {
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

export function InspectionStatusBadges({ item }: { item: OfficeRecallHubItem }) {
  const wh = item.warehouseInspectionStatus
  const site = item.siteProcessStatus
  const sabang = item.sabangnetClaimStatus

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {wh === 'pending' && (
        <span className="rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-800">
          물류 검수대기
        </span>
      )}
      {wh === 'normal_remorse' && (
        <span className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
          물류 검수완료: 단순변심 정상
        </span>
      )}
      {wh === 'issue_flagged' && (
        <span className="rounded-md border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-800">
          물류 검수완료: ⚠️ 문제발견
        </span>
      )}

      {site === 'hold_issue' ? (
        <span className="rounded-md border border-red-400 bg-red-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
          🚨 문제보류 · 담당자 확인필요
        </span>
      ) : site === 'completed' && sabang === 'completed' ? (
        <span className="rounded-md border border-emerald-400 bg-emerald-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
          사이트 처리완료 · 사방넷 반영완료
        </span>
      ) : (
        <>
          {site !== 'not_applicable' && (
            <span
              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                site === 'completed'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : site === 'auto_processing'
                    ? 'border-sky-300 bg-sky-50 text-sky-800'
                    : site === 'failed'
                      ? 'border-red-300 bg-red-50 text-red-800'
                      : 'border-amber-300 bg-amber-50 text-amber-800'
              }`}
            >
              사이트:{' '}
              {site === 'completed'
                ? '완료'
                : site === 'auto_processing'
                  ? '자동처리중'
                  : site === 'failed'
                    ? '실패'
                    : '자동처리 대기'}
            </span>
          )}
          {sabang !== 'not_applicable' && (
            <span
              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                sabang === 'completed'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : sabang === 'in_progress'
                    ? 'border-sky-300 bg-sky-50 text-sky-800'
                    : sabang === 'failed'
                      ? 'border-red-300 bg-red-50 text-red-800'
                      : 'border-slate-300 bg-slate-50 text-slate-700'
              }`}
            >
              사방넷:{' '}
              {sabang === 'completed'
                ? '완료'
                : sabang === 'in_progress'
                  ? '진행중'
                  : sabang === 'failed'
                    ? '실패'
                    : '대기'}
            </span>
          )}
        </>
      )}
    </div>
  )
}

interface ActiveInspectionCardProps {
  item: OfficeRecallHubItem
  onCompleted: (updated: OfficeRecallHubItem) => void
  onClose?: () => void
}

export function ActiveWarehouseInspectionCard({
  item,
  onCompleted,
  onClose,
}: ActiveInspectionCardProps) {
  const [claimType, setClaimType] = useState<ExchangeReturnClaimType>(item.claimType ?? 'return')
  const [showIssueForm, setShowIssueForm] = useState(item.warehouseInspectionStatus === 'issue_flagged')
  const [selectedTags, setSelectedTags] = useState<string[]>(item.warehouseIssueTags ?? [])
  const [memo, setMemo] = useState(item.warehouseMemo ?? '')
  const [mediaUrlInput, setMediaUrlInput] = useState((item.warehouseMediaUrls ?? []).join('\n'))
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [faultDisputeWarning, setFaultDisputeWarning] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  useEffect(() => {
    setClaimType(item.claimType ?? 'return')
    setShowIssueForm(item.warehouseInspectionStatus === 'issue_flagged')
    setSelectedTags(item.warehouseIssueTags ?? [])
    setMemo(item.warehouseMemo ?? '')
    setMediaUrlInput((item.warehouseMediaUrls ?? []).join('\n'))
    setFaultDisputeWarning(null)
    setErrorMsg(null)
    setSuccessMsg(null)
  }, [item.id, item.claimType, item.warehouseInspectionStatus, item.warehouseIssueTags, item.warehouseMemo, item.warehouseMediaUrls])

  const toggleTag = (code: string) => {
    setSelectedTags((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    )
  }

  const submitInspection = async (
    result: 'normal_remorse' | 'issue_flagged',
    confirmFaultDisputeOverride = false,
  ) => {
    unlockScanAudio()
    setSubmitting(true)
    setErrorMsg(null)
    setSuccessMsg(null)
    try {
      const mediaUrls = mediaUrlInput
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean)

      const res = await fetch(`/api/shipping/office-recalls/${item.id}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inspectionResult: result,
          claimType,
          issueTags: result === 'issue_flagged' ? selectedTags : [],
          warehouseMemo: memo.trim() || undefined,
          inspectionMediaUrls: mediaUrls,
          confirmFaultDisputeOverride,
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        needsFaultDisputeConfirm?: boolean
        warning?: string
        item?: OfficeRecallHubItem
      }
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error ?? '검수 결과 저장에 실패했습니다.')
        return
      }
      if (json.needsFaultDisputeConfirm) {
        setFaultDisputeWarning(
          json.warning ?? '고객 불량 주장 vs 실물 정상 — 반품배송비 귀책 확인 필요(문제건으로 분류 권장)',
        )
        playErrorBuzzer()
        return
      }
      setFaultDisputeWarning(null)
      if (result === 'normal_remorse') {
        playSuccessChime()
        speakScanMessage('단순변심 정상입고 완료')
        setSuccessMsg('단순변심 정상입고 완료 — 사이트·사방넷 자동처리 큐로 전달되었습니다.')
      } else {
        playErrorBuzzer()
        speakScanMessage('문제건 보류 등록')
        setSuccessMsg('문제건 보류 완료 — 자동처리가 중단되고 담당자 알람 큐에 등록되었습니다.')
      }
      if (json.item) {
        onCompleted(json.item)
      }
    } catch {
      setErrorMsg('검수 요청 중 네트워크 오류가 발생했습니다.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      data-testid="warehouse-inspection-card"
      className="rounded-xl border-2 border-sky-300 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-sky-700 px-2 py-0.5 text-xs font-extrabold text-white">
              {claimType === 'exchange' ? '교환 검수' : '반품 검수'}
            </span>
            <span className="font-mono text-base font-extrabold text-slate-900">
              {item.trackingNumber}
            </span>
            {item.customerClaimsSellerFault ? (
              <span className="rounded-full border border-red-300 bg-red-50 px-2.5 py-0.5 text-xs font-bold text-red-700">
                ⚠️ 고객 주장: 파손·불량·오배송
              </span>
            ) : (
              <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                고객 사유: {item.customerClaimReason || '단순변심 / 미기재'}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="font-semibold text-slate-800">{item.marketplaceName}</span>
            {item.marketplaceOrderId && (
              <span>
                주문번호: <strong className="font-mono">{item.marketplaceOrderId}</strong>
              </span>
            )}
            {item.sabangnetOrderId && (
              <span>
                사방넷: <strong className="font-mono">{item.sabangnetOrderId}</strong>
              </span>
            )}
            {item.warehouseLocation && (
              <span className="rounded bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800">
                창고위치: {item.warehouseLocation}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setClaimType('return')}
              className={`rounded px-2 py-1 font-bold ${
                claimType === 'return' ? 'bg-sky-600 text-white' : 'text-slate-600'
              }`}
            >
              반품
            </button>
            <button
              type="button"
              onClick={() => setClaimType('exchange')}
              className={`rounded px-2 py-1 font-bold ${
                claimType === 'exchange' ? 'bg-indigo-600 text-white' : 'text-slate-600'
              }`}
            >
              교환
            </button>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded border px-2 py-1 text-xs text-slate-500 hover:bg-slate-50"
            >
              닫기
            </button>
          )}
        </div>
      </div>

      {/* Items + Customer Media */}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border bg-slate-50 p-3">
          <div className="text-xs font-bold text-slate-500">회수 상품 / SKU / 수량</div>
          {item.items.length > 0 ? (
            <ul className="mt-1.5 space-y-1 text-sm">
              {item.items.map((it, idx) => (
                <li key={`${it.sku ?? it.productName}-${idx}`} className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-slate-900">{it.productName}</span>
                  {it.optionName && <span className="text-xs text-slate-600">({it.optionName})</span>}
                  {it.sku && (
                    <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200">
                      {it.sku}
                    </span>
                  )}
                  <span className="font-mono text-xs font-extrabold text-sky-700">×{it.quantity}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-slate-500">등록된 품목 정보 없음 (운송장 기준 검수 기록)</p>
          )}
          <div className="mt-2">
            <InspectionStatusBadges item={item} />
          </div>
        </div>

        <div className="rounded-lg border bg-slate-50 p-3">
          <div className="flex items-center gap-1 text-xs font-bold text-slate-500">
            <ImageIcon className="h-3.5 w-3.5" />
            고객 첨부 사진·영상 ({item.customerMedia.length}건)
          </div>
          {item.customerMedia.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-2">
              {item.customerMedia.map((m, idx) => (
                <a
                  key={`${m.url}-${idx}`}
                  href={m.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group relative flex h-16 w-16 items-center justify-center overflow-hidden rounded border bg-white hover:ring-2 hover:ring-sky-400"
                >
                  {m.kind === 'video' ? (
                    <div className="flex flex-col items-center text-[10px] font-bold text-sky-700">
                      <Video className="h-5 w-5" />
                      영상
                    </div>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={m.url} alt={m.label || '고객 첨부'} className="h-full w-full object-cover" />
                  )}
                </a>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-xs text-slate-500">첨부된 사진·영상이 없습니다.</p>
          )}
        </div>
      </div>

      {/* Fault-dispute automatic safety prompt */}
      {faultDisputeWarning && (
        <div
          role="alert"
          data-testid="fault-dispute-warning"
          className="mt-3 rounded-lg border-2 border-amber-400 bg-amber-50 p-3 text-sm text-amber-950"
        >
          <div className="flex items-center gap-2 font-extrabold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>{faultDisputeWarning}</span>
          </div>
          <p className="mt-1 text-xs text-amber-800">
            고객이 불량/파손/오배송으로 접수한 건을 정상입고로 바로 자동처리하면 반품배송비 부담 분쟁이 발생할 수 있습니다.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setFaultDisputeWarning(null)
                setShowIssueForm(true)
                setSelectedTags((prev) => (prev.includes('fault_dispute') ? prev : [...prev, 'fault_dispute']))
              }}
              className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-red-700"
            >
              ⚠️ 귀책확인 문제건으로 전환
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitInspection('normal_remorse', true)}
              className="rounded-lg border border-emerald-600 bg-white px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
            >
              단순변심 정상 확정
            </button>
          </div>
        </div>
      )}

      {/* 2-Branch Primary Action Buttons */}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void submitInspection('normal_remorse', false)}
          className="flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>✅ 이상없음 · 정상입고 완료 (단순변심 자동처리)</span>
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => setShowIssueForm((v) => !v)}
          className="flex items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-red-700 disabled:opacity-50"
        >
          <AlertTriangle className="h-4 w-4" />
          <span>⚠️ 문제있음 · 확인필요 (자동처리 보류)</span>
        </button>
      </div>

      {/* Issue Tag Form (Branch B) */}
      {showIssueForm && (
        <div className="mt-3 rounded-lg border-2 border-red-200 bg-red-50/70 p-3">
          <div className="text-xs font-extrabold text-red-900">문제 사유 태그 선택 (복수 선택 가능)</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {ISSUE_TAGS.map((tag) => {
              const active = selectedTags.includes(tag.code)
              return (
                <button
                  key={tag.code}
                  type="button"
                  onClick={() => toggleTag(tag.code)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-bold transition ${
                    active
                      ? 'border-red-700 bg-red-600 text-white'
                      : 'border-red-200 bg-white text-red-900 hover:bg-red-100'
                  }`}
                >
                  {tag.label}
                </button>
              )
            })}
          </div>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="물류 현장 한 줄 메모 (예: 박스 찢어짐 · 본품 사용흔적 확인)"
              className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-red-500 focus:outline-none"
            />
            <input
              type="text"
              value={mediaUrlInput}
              onChange={(e) => setMediaUrlInput(e.target.value)}
              placeholder="검수 증빙 사진 URL (선택, 쉼표 구분)"
              className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-red-500 focus:outline-none"
            />
          </div>
          <div className="mt-2.5 flex justify-end">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitInspection('issue_flagged', false)}
              className="rounded-lg bg-red-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-red-800 disabled:opacity-50"
            >
              {submitting ? '처리 중...' : '⚠️ 문제건 보류 확정 (자동처리 중단 · 알람 전송)'}
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="mt-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="mt-2 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
          {successMsg}
        </div>
      )}
    </div>
  )
}

export function WarehouseReturnInspectionBar() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [trackingInput, setTrackingInput] = useState('')
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [activeItem, setActiveItem] = useState<OfficeRecallHubItem | null>(null)
  const [summary, setSummary] = useState<OfficeRecallHubSummary | null>(null)
  const [items, setItems] = useState<OfficeRecallHubItem[]>([])
  const [queueTab, setQueueTab] = useState<QueueSubTab>('pending')
  const [loading, setLoading] = useState(false)

  const loadQueue = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/shipping/office-recalls?category=exchange_return&recallStatus=recalled_and_discarded&limit=100', {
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
  }, [])

  useEffect(() => {
    void loadQueue()
  }, [loadQueue])

  const handleBarcodeScan = async (e: FormEvent) => {
    e.preventDefault()
    unlockScanAudio()
    const trimmed = trackingInput.trim()
    if (!trimmed) return
    setScanning(true)
    setScanError(null)
    try {
      const res = await fetch('/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackingNumber: trimmed,
          sourceMode: 'warehouse_return_scan',
          forcedCategory: 'exchange_return',
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        ttsText?: string
        item?: OfficeRecallHubItem
      }
      if (!res.ok || !json.ok || !json.item) {
        setScanError(json.error ?? '송장 스캔 처리에 실패했습니다.')
        playErrorBuzzer()
        return
      }
      playSuccessChime()
      speakScanMessage(json.ttsText || '교환 반품 확인')
      setActiveItem(json.item)
      setTrackingInput('')
      await loadQueue()
    } catch {
      setScanError('송장 스캔 중 네트워크 오류가 발생했습니다.')
    } finally {
      setScanning(false)
      inputRef.current?.focus()
    }
  }

  const filteredItems = items.filter((item) => {
    if (queueTab === 'pending') return item.warehouseInspectionStatus === 'pending'
    if (queueTab === 'normal_remorse') {
      return (
        item.warehouseInspectionStatus === 'normal_remorse'
        && item.siteProcessStatus !== 'hold_issue'
        && item.exchangeReturnStatus !== 'completed'
      )
    }
    if (queueTab === 'issue_hold') {
      return item.warehouseInspectionStatus === 'issue_flagged' || item.siteProcessStatus === 'hold_issue'
    }
    return item.exchangeReturnStatus === 'completed'
  })

  const issueCount = summary?.warehouseIssueHold ?? 0

  return (
    <section
      data-testid="cs-warehouse-inspection-bar"
      className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/90 p-3 shadow-xs"
    >
      {/* Problem / Special Alert Banner */}
      {issueCount > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-300 bg-red-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>🚨 문제·특이건 확인 필요: 자동처리 보류 {issueCount}건 (담당자 확인 필요)</span>
          </div>
          <button
            type="button"
            onClick={() => setQueueTab('issue_hold')}
            className="rounded bg-white px-2.5 py-1 text-xs font-extrabold text-red-700 hover:bg-red-50"
          >
            문제보류 건 바로보기
          </button>
        </div>
      )}

      {/* Auto-Focus Barcode Scan Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <form onSubmit={handleBarcodeScan} className="flex flex-1 flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800">
            <Barcode className="h-4 w-4 text-sky-600" />
            <span>물류 교환·반품 송장 스캔</span>
          </div>
          <input
            ref={inputRef}
            type="text"
            autoFocus
            value={trackingInput}
            onChange={(e) => setTrackingInput(e.target.value)}
            placeholder="반송장(회수송장) 또는 원송장 바코드 스캔 후 Enter..."
            className="min-w-[260px] flex-1 rounded-lg border-2 border-sky-300 bg-white px-3 py-1.5 font-mono text-sm font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={scanning}
            className="rounded-lg bg-sky-700 px-3.5 py-1.5 text-xs font-extrabold text-white hover:bg-sky-800 disabled:opacity-50"
          >
            {scanning ? '조회 중...' : '송장 스캔·검수열기'}
          </button>
        </form>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadQueue()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            새로고침
          </button>
          <Link
            href="/shipping/office-recall"
            className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
          >
            회수송장 스캔·폐기
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {scanError && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700">
          {scanError}
        </div>
      )}

      {/* Active Scanned / Selected Inspection Card */}
      {activeItem && (
        <ActiveWarehouseInspectionCard
          item={activeItem}
          onCompleted={(updated) => {
            setActiveItem(updated)
            void loadQueue()
            inputRef.current?.focus()
          }}
          onClose={() => {
            setActiveItem(null)
            inputRef.current?.focus()
          }}
        />
      )}

      {/* Synced Queue Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-t pt-2">
        {(
          [
            { key: 'pending', label: '물류 검수대기', count: summary?.warehouseInspectionPending ?? 0 },
            { key: 'normal_remorse', label: '단순변심 자동처리', count: summary?.warehouseNormalRemorse ?? 0 },
            { key: 'issue_hold', label: '🚨 문제보류·확인필요', count: summary?.warehouseIssueHold ?? 0 },
            {
              key: 'completed',
              label: '처리완료',
              count: items.filter((i) => i.exchangeReturnStatus === 'completed').length,
            },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setQueueTab(t.key)}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold transition ${
              queueTab === t.key
                ? t.key === 'issue_hold'
                  ? 'bg-red-600 text-white'
                  : 'bg-slate-900 text-white'
                : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100'
            }`}
          >
            <span>{t.label}</span>
            <span className="rounded-full bg-black/10 px-1.5 py-0.2 text-[11px] tabular-nums">
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {/* Compact Synced List */}
      {filteredItems.length > 0 && (
        <div className="max-h-48 overflow-y-auto rounded-lg border bg-white">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold text-slate-600">
              <tr>
                <th className="px-2.5 py-1.5">시각</th>
                <th className="px-2.5 py-1.5">운송장</th>
                <th className="px-2.5 py-1.5">판매처·주문번호</th>
                <th className="px-2.5 py-1.5">상품/SKU</th>
                <th className="px-2.5 py-1.5">상태</th>
                <th className="px-2.5 py-1.5 text-right">작업</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {filteredItems.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-2.5 py-1.5 whitespace-nowrap text-slate-500">
                    {formatKstShort(row.warehouseInspectedAt ?? row.recalledAt)}
                  </td>
                  <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">
                    {row.trackingNumber}
                  </td>
                  <td className="px-2.5 py-1.5">
                    <span className="font-semibold text-slate-800">{row.marketplaceName}</span>
                    {row.marketplaceOrderId && (
                      <span className="ml-1 font-mono text-slate-500">{row.marketplaceOrderId}</span>
                    )}
                  </td>
                  <td className="px-2.5 py-1.5 max-w-[240px] truncate text-slate-700">
                    {row.items[0]
                      ? `${row.items[0].productName}${row.items[0].sku ? ` [${row.items[0].sku}]` : ''} ×${row.items[0].quantity}`
                      : row.classificationReason}
                  </td>
                  <td className="px-2.5 py-1.5">
                    <InspectionStatusBadges item={row} />
                  </td>
                  <td className="px-2.5 py-1.5 text-right">
                    <button
                      type="button"
                      onClick={() => setActiveItem(row)}
                      className="rounded bg-sky-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-sky-700"
                    >
                      검수 열기
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
