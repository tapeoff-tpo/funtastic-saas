'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  MapPin,
  Package,
  Plus,
  Scale,
  Search,
  ShieldAlert,
  Truck,
  X,
} from 'lucide-react'
import { ClaimMediaViewer, type ClaimMediaItem } from '@/components/cs/claim-media-viewer'
import {
  ClaimPipelineStepper,
  TripleStageBadges,
} from '@/components/cs/claim-pipeline-stepper'
import { ClaimWorkflowEditor } from '@/components/cs/claim-workflow-editor'
import { ManualRegistration } from '@/components/cs/manual-registration'
import { BotBatchIngestPanel } from '@/components/cs/bot-batch-ingest-panel'
import {
  CsOrderDetailModal,
  type CsOrderDetailFallback,
} from '@/components/cs/cs-order-detail-modal'
import {
  buildCarrierTrackingUrl,
  classifyClaimFaultAndFee,
  computeElapsedDays,
  deriveTripleStagesAndPipeline,
  maskCustomerName,
  type LinkedRecallSummary,
} from '@/lib/cs/claims-presentation'
import {
  CLAIM_INSPECTION_FAULT_LABELS,
  CLAIM_INSPECTION_VERDICT_LABELS,
  INSPECTION_REQUIRED_MESSAGE,
  type ClaimInspectionRecord,
} from '@/lib/cs/claim-inspection'
import type { ClaimWorkflow } from '@/lib/cs/claim-workflow'
import {
  CLAIM_EXCEPTION_STATUS_STEPS,
  CLAIM_MAIN_STATUS_STEPS,
  CLAIM_STATUS_LABELS,
  getClaimRowTransitions,
  type ClaimStatusFilterValue,
} from '@/lib/orders/claim-status'
import { updateClaimMemo, updateClaimStatus } from '@/lib/orders/claims-actions'
import type {
  ClaimMarketplaceCount,
  ClaimSortMode,
  ClaimStatusSummary,
  ClaimTypeCounts,
  ClaimUrgentCounts,
  ClaimUrgentFilter,
  UnrecalledCancelPreview,
} from '@/lib/orders/claims-queries'
import type { ClaimStatus, ClaimType } from '@/lib/orders/types'
import type { OfficeRecallHubItem } from '@/lib/shipping/office-recall-hub'

export interface SerializableClaimRow {
  id: string
  orderId: string | null
  marketplaceId: string
  marketplaceName: string
  marketplaceClaimId: string
  claimType: ClaimType
  claimStatus: ClaimStatus
  reason: string | null
  originalReason: string | null
  processingMemo: string | null
  images: string[]
  media: ClaimMediaItem[]
  workflow: ClaimWorkflow | null
  inspection: ClaimInspectionRecord | null
  requestedAt: string
  updatedAt: string
  buyerName: string | null
  recipientName: string | null
  marketplaceOrderId: string | null
  productName: string | null
  optionName: string | null
  sku: string | null
  quantity: number
  warehouseLocation: string | null
  availableStock: number | null
  sabangnetOrderId: string | null
  originalTrackingNumber: string | null
  originalCarrier: string | null
  returnTrackingNumber: string | null
  reshipTrackingNumber: string | null
  sourceUrl: string | null
  faultType: string | null
  reasonCategory: string | null
  linkedRecall: LinkedRecallSummary | null
}

const CLAIM_TYPE_LABELS: Record<ClaimType, string> = {
  return: '반품',
  exchange: '교환',
  cancel: '취소',
}

const CLAIM_TYPE_BADGE_CLASSES: Record<ClaimType, string> = {
  return: 'border-amber-300 bg-amber-100 text-amber-900',
  exchange: 'border-indigo-300 bg-indigo-100 text-indigo-900',
  cancel: 'border-rose-300 bg-rose-100 text-rose-900',
}

const ISSUE_TAG_CHIPS = [
  { code: 'damaged_defective', label: '파손·불량' },
  { code: 'used_or_missing_parts', label: '사용흔적·구성품누락' },
  { code: 'wrong_item_or_qty', label: '수량·상품불일치' },
  { code: 'fault_dispute', label: '귀책분쟁' },
  { code: 'fee_manual_check', label: '배송비확인' },
  { code: 'other_issue', label: '기타' },
] as const

function formatMmDd(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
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

interface ClaimsControlTowerProps {
  claims: SerializableClaimRow[]
  total: number
  page: number
  pageSize: number
  marketplaces: Array<{ value: string; label: string }>
  marketplaceCounts: ClaimMarketplaceCount[]
  statusCounts: ClaimStatusSummary
  typeCounts: ClaimTypeCounts
  urgentCounts: ClaimUrgentCounts
  unrecalledCancelItems: UnrecalledCancelPreview[]
  activeFilters: {
    claimType?: ClaimType
    claimStatus: ClaimStatusFilterValue
    urgent?: ClaimUrgentFilter
    marketplace?: string
    search?: string
    sort: ClaimSortMode
  }
  canEditClaims: boolean
  showManualRegistration: boolean
}

export function ClaimsControlTower({
  claims: initialClaims,
  total,
  page,
  pageSize,
  marketplaceCounts,
  statusCounts,
  typeCounts,
  urgentCounts,
  unrecalledCancelItems,
  activeFilters,
  canEditClaims,
  showManualRegistration,
}: ClaimsControlTowerProps) {
  const router = useRouter()
  const [rows, setRows] = useState<SerializableClaimRow[]>(initialClaims)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [showManualPanel, setShowManualPanel] = useState(false)
  const [showBatchPanel, setShowBatchPanel] = useState(false)
  const [orderModalTarget, setOrderModalTarget] = useState<{
    orderId: string | null
    fallback: CsOrderDetailFallback
  } | null>(null)

  // Detail drawer state
  const [memoDraft, setMemoDraft] = useState('')
  const [memoFeedback, setMemoFeedback] = useState<string | null>(null)
  const [memoSaving, setMemoSaving] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [statusUpdating, setStatusUpdating] = useState(false)

  // Inline quick warehouse inspection inside detail drawer
  const [showInlineIssueForm, setShowInlineIssueForm] = useState(false)
  const [inlineIssueTags, setInlineIssueTags] = useState<string[]>([])
  const [inlineWhMemo, setInlineWhMemo] = useState('')
  const [inlineInspectBusy, setInlineInspectBusy] = useState(false)
  const [inlineFaultWarning, setInlineFaultWarning] = useState<string | null>(null)
  const [inlineInspectMsg, setInlineInspectMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    setRows(initialClaims)
  }, [initialClaims])

  const selectedClaim = rows.find((c) => c.id === selectedId) ?? null

  useEffect(() => {
    if (!selectedClaim) return
    setMemoDraft(selectedClaim.processingMemo ?? '')
    setMemoFeedback(null)
    setStatusError(null)
    setShowInlineIssueForm(false)
    setInlineIssueTags(selectedClaim.linkedRecall?.warehouseIssueTags ?? [])
    setInlineWhMemo(selectedClaim.linkedRecall?.warehouseMemo ?? '')
    setInlineFaultWarning(null)
    setInlineInspectMsg(null)
  }, [selectedClaim])

  const totalPages = Math.max(Math.ceil(total / pageSize), 1)

  function buildUrl(overrides: {
    claimType?: ClaimType | ''
    claimStatus?: ClaimStatusFilterValue | 'all' | ''
    urgent?: ClaimUrgentFilter | ''
    marketplace?: string
    search?: string
    sort?: ClaimSortMode
    page?: number
  }): string {
    const sp = new URLSearchParams()
    const nextType = overrides.claimType !== undefined ? overrides.claimType : (activeFilters.claimType ?? '')
    const nextStatus =
      overrides.claimStatus !== undefined ? overrides.claimStatus : activeFilters.claimStatus
    const nextUrgent = overrides.urgent !== undefined ? overrides.urgent : (activeFilters.urgent ?? '')
    const nextMkt =
      overrides.marketplace !== undefined ? overrides.marketplace : (activeFilters.marketplace ?? '')
    const nextSearch =
      overrides.search !== undefined ? overrides.search : (activeFilters.search ?? '')
    const nextSort = overrides.sort !== undefined ? overrides.sort : activeFilters.sort
    const nextPage = overrides.page ?? 1

    if (nextType) sp.set('claimType', nextType)
    if (nextStatus && nextStatus !== 'open') sp.set('claimStatus', nextStatus)
    if (nextUrgent) sp.set('urgent', nextUrgent)
    if (nextMkt) sp.set('marketplace', nextMkt)
    if (nextSearch) sp.set('search', nextSearch)
    if (nextSort && nextSort !== 'open_first') sp.set('sort', nextSort)
    if (nextPage > 1) sp.set('page', String(nextPage))
    const qs = sp.toString()
    return `/orders/claims${qs ? `?${qs}` : ''}`
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(text)
      setTimeout(() => setCopiedId(null), 1500)
    } catch {
      // ignore
    }
  }

  const handleSaveMemo = async () => {
    if (!selectedClaim) return
    setMemoFeedback(null)
    setMemoSaving(true)
    try {
      const res = await updateClaimMemo(selectedClaim.id, memoDraft.trim())
      if (res.success) {
        setMemoFeedback('저장됨')
        setRows((prev) =>
          prev.map((r) =>
            r.id === selectedClaim.id ? { ...r, processingMemo: memoDraft.trim() || null } : r,
          ),
        )
        router.refresh()
      } else {
        setMemoFeedback(res.error ?? '저장 실패')
      }
    } finally {
      setMemoSaving(false)
    }
  }

  const handleStatusChange = async (nextStatus: ClaimStatus) => {
    if (!selectedClaim) return
    const requiresInspection =
      selectedClaim.claimType === 'return' || selectedClaim.claimType === 'exchange'
    const isInspectionDone =
      selectedClaim.inspection?.status === 'done'
      || selectedClaim.linkedRecall?.warehouseInspectionStatus === 'normal_remorse'
      || selectedClaim.linkedRecall?.warehouseInspectionStatus === 'issue_flagged'

    if (nextStatus === 'completed' && requiresInspection && !isInspectionDone) {
      setStatusError(INSPECTION_REQUIRED_MESSAGE)
      return
    }
    setStatusError(null)
    setStatusUpdating(true)
    try {
      const res = await updateClaimStatus(selectedClaim.id, nextStatus)
      if (!res.success) {
        setStatusError(res.error ?? '상태 변경에 실패했습니다.')
        return
      }
      setRows((prev) =>
        prev.map((r) => (r.id === selectedClaim.id ? { ...r, claimStatus: nextStatus } : r)),
      )
      router.refresh()
    } finally {
      setStatusUpdating(false)
    }
  }

  const handleInlineInspect = async (
    result: 'normal_remorse' | 'issue_flagged',
    confirmFaultDisputeOverride = false,
  ) => {
    if (!selectedClaim) return
    setInlineInspectBusy(true)
    setInlineInspectMsg(null)
    try {
      let recallId = selectedClaim.linkedRecall?.id ?? null
      if (!recallId) {
        const syntheticTracking =
          selectedClaim.returnTrackingNumber
          || selectedClaim.originalTrackingNumber
          || selectedClaim.marketplaceOrderId
          || selectedClaim.marketplaceClaimId
        const createRes = await fetch('/api/shipping/office-recalls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            trackingNumber: syntheticTracking,
            sourceMode: 'warehouse_return_scan',
            forcedCategory: 'exchange_return',
            claimId: selectedClaim.id,
          }),
        })
        const createJson = (await createRes.json()) as {
          ok?: boolean
          error?: string
          item?: OfficeRecallHubItem
        }
        if (!createRes.ok || !createJson.ok || !createJson.item) {
          setInlineInspectMsg({ tone: 'error', text: createJson.error ?? '검수 연결 실패' })
          return
        }
        recallId = createJson.item.id
      }

      const res = await fetch(`/api/shipping/office-recalls/${recallId}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inspectionResult: result,
          claimType: selectedClaim.claimType === 'exchange' ? 'exchange' : 'return',
          issueTags: result === 'issue_flagged' ? inlineIssueTags : [],
          warehouseMemo: inlineWhMemo.trim() || undefined,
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
        setInlineInspectMsg({ tone: 'error', text: json.error ?? '검수 저장 실패' })
        return
      }
      if (json.needsFaultDisputeConfirm) {
        setInlineFaultWarning(
          json.warning ?? '고객 불량 주장 vs 실물 정상 — 반품배송비 귀책 확인 필요',
        )
        return
      }
      setInlineFaultWarning(null)
      if (json.item) {
        const updatedRecall: LinkedRecallSummary = {
          id: json.item.id,
          trackingNumber: json.item.trackingNumber,
          warehouseInspectionStatus: json.item.warehouseInspectionStatus,
          warehouseInspectedAt: json.item.warehouseInspectedAt,
          warehouseInspectedByLabel: json.item.warehouseInspectedByLabel,
          warehouseIssueTags: json.item.warehouseIssueTags,
          warehouseMemo: json.item.warehouseMemo,
          warehouseMediaUrls: json.item.warehouseMediaUrls,
          restockEligible: json.item.restockEligible,
          siteProcessStatus: json.item.siteProcessStatus,
          siteProcessedAt: json.item.siteProcessedAt,
          siteProcessNote: json.item.siteProcessNote,
          sabangnetClaimStatus: json.item.sabangnetClaimStatus,
          sabangnetClaimProcessedAt: json.item.sabangnetClaimProcessedAt,
          restockStatus: json.item.restockStatus,
          exchangeReturnStatus: json.item.exchangeReturnStatus,
          customerMedia: json.item.customerMedia,
        }
        setRows((prev) =>
          prev.map((r) => (r.id === selectedClaim.id ? { ...r, linkedRecall: updatedRecall } : r)),
        )
      }
      setInlineInspectMsg({
        tone: 'ok',
        text:
          result === 'normal_remorse'
            ? '정상입고 완료 — 자동처리 큐 및 알림이 발송되었습니다.'
            : '문제건 보류 확정 — 자동승인 중단 및 알림이 발송되었습니다.',
      })
      router.refresh()
    } catch {
      setInlineInspectMsg({ tone: 'error', text: '네트워크 오류가 발생했습니다.' })
    } finally {
      setInlineInspectBusy(false)
    }
  }

  // Active tab highlight calculation
  const isCompletedTab = !activeFilters.urgent && activeFilters.claimStatus === 'completed'
  const isIssueTab = activeFilters.urgent === 'issue_or_fee'
  const isOpenAllTab =
    !activeFilters.urgent
    && !activeFilters.claimType
    && activeFilters.claimStatus === 'open'
  const isReturnTab =
    !activeFilters.urgent
    && activeFilters.claimType === 'return'
    && activeFilters.claimStatus === 'open'
  const isExchangeTab =
    !activeFilters.urgent
    && activeFilters.claimType === 'exchange'
    && activeFilters.claimStatus === 'open'
  const isCancelTab =
    !activeFilters.urgent
    && activeFilters.claimType === 'cancel'
    && activeFilters.claimStatus === 'open'

  const activeMktChips = marketplaceCounts.filter((m) => m.openCount > 0 || m.value === activeFilters.marketplace)
  const totalOpenAllMalls = typeCounts.openTotal

  const selectedStages = selectedClaim
    ? deriveTripleStagesAndPipeline({
        claimType: selectedClaim.claimType,
        claimStatus: selectedClaim.claimStatus,
        requestedAt: selectedClaim.requestedAt,
        inspection: selectedClaim.inspection,
        workflow: selectedClaim.workflow,
        recall: selectedClaim.linkedRecall,
      })
    : null
  const selectedFault = selectedClaim
    ? classifyClaimFaultAndFee({
        reason: selectedClaim.originalReason ?? selectedClaim.reason,
        faultType: selectedClaim.faultType,
        reasonCategory: selectedClaim.reasonCategory,
        warehouseInspectionStatus: selectedClaim.linkedRecall?.warehouseInspectionStatus,
        warehouseIssueTags: selectedClaim.linkedRecall?.warehouseIssueTags,
        inspection: selectedClaim.inspection,
      })
    : null

  return (
    <div className="min-w-0 space-y-4 overflow-x-hidden pb-10">
      {/* 1. Top Traffic-Light Alert Banner Center (4 Urgent Categories — One-Click Filter Jump!) */}
      <section
        aria-label="긴급 확인 필요 클레임 알람 배너 센터"
        data-testid="claims-urgent-banner-center"
        className="rounded-xl border border-slate-200 bg-gradient-to-b from-slate-50/90 to-white p-3.5 shadow-xs"
      >
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-red-100 text-red-700">
              <ShieldAlert className="h-4 w-4" />
            </span>
            <h1 className="text-sm font-extrabold text-slate-900">
              🚨 긴급 확인 필요 클레임 컨트롤 타워
            </h1>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              25개 쇼핑몰 통합 · 카드 클릭 시 해당 목록 즉시 필터
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {showManualRegistration && (
              <button
                type="button"
                onClick={() => setShowManualPanel((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100"
              >
                <Plus className="h-3.5 w-3.5" />
                수기 클레임 등록
              </button>
            )}
            {canEditClaims && (
              <button
                type="button"
                onClick={() => setShowBatchPanel((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-slate-500" />
                일괄 안전 등록
              </button>
            )}
            {activeFilters.urgent && (
              <Link
                href="/orders/claims"
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                긴급 필터 해제 ×
              </Link>
            )}
          </div>
        </div>
        {showManualRegistration && showManualPanel && (
          <div className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
            <ManualRegistration source="claim" defaultType={activeFilters.claimType} />
          </div>
        )}
        {canEditClaims && showBatchPanel && (
          <div className="mb-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <BotBatchIngestPanel
              defaultEntityType="claim"
              title="클레임 JSON / CSV 일괄 안전 등록"
            />
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-4">
          {/* Card 1: 🚨 물류 문제발견 보류건 */}
          <Link
            href={buildUrl({ urgent: 'issue_hold', claimType: '', claimStatus: 'open', page: 1 })}
            data-testid="urgent-card-issue-hold"
            className={`group flex flex-col justify-between rounded-xl border-2 p-3 transition-all ${
              activeFilters.urgent === 'issue_hold'
                ? 'border-red-600 bg-red-50 ring-2 ring-red-200'
                : urgentCounts.issueHold > 0
                  ? 'border-red-200 bg-red-50/70 hover:border-red-400 hover:bg-red-50'
                  : 'border-slate-200 bg-white hover:border-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
                🚨 물류 문제발견 보류건
              </span>
              <span className="text-xl font-extrabold tabular-nums text-red-700">
                {urgentCounts.issueHold.toLocaleString('ko-KR')}
                <span className="ml-0.5 text-xs font-semibold">건</span>
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-slate-600">
              실물 파손·사용흔적·구성품 누락 등으로 자동승인이 보류된 건
            </p>
            <div className="mt-2 flex items-center justify-between text-[11px] font-bold text-red-700 group-hover:underline">
              <span>문제 보류건만 보기</span>
              <span>→</span>
            </div>
          </Link>

          {/* Card 2: ⚖️ 배송비 귀책 · 수동차감 확인 필요건 */}
          <Link
            href={buildUrl({ urgent: 'fee_dispute', claimType: '', claimStatus: 'open', page: 1 })}
            data-testid="urgent-card-fee-dispute"
            className={`group flex flex-col justify-between rounded-xl border-2 p-3 transition-all ${
              activeFilters.urgent === 'fee_dispute'
                ? 'border-amber-600 bg-amber-50 ring-2 ring-amber-200'
                : urgentCounts.feeDispute > 0
                  ? 'border-amber-200 bg-amber-50/70 hover:border-amber-400 hover:bg-amber-50'
                  : 'border-slate-200 bg-white hover:border-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-600 px-2 py-0.5 text-[11px] font-bold text-white">
                <Scale className="h-3 w-3" />
                배송비 귀책 · 수동차감 확인
              </span>
              <span className="text-xl font-extrabold tabular-nums text-amber-800">
                {urgentCounts.feeDispute.toLocaleString('ko-KR')}
                <span className="ml-0.5 text-xs font-semibold">건</span>
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-slate-600">
              고객 불량 주장 · 귀책 분쟁 · 환불배송비 수동 차감 확인 대상
            </p>
            <div className="mt-2 flex items-center justify-between text-[11px] font-bold text-amber-800 group-hover:underline">
              <span>귀책·배송비 확인건 보기</span>
              <span>→</span>
            </div>
          </Link>

          {/* Card 3: ⏳ 수거지연 (3일+ 미입고) 건 */}
          <Link
            href={buildUrl({ urgent: 'pickup_delayed', claimType: '', claimStatus: 'open', page: 1 })}
            data-testid="urgent-card-pickup-delayed"
            className={`group flex flex-col justify-between rounded-xl border-2 p-3 transition-all ${
              activeFilters.urgent === 'pickup_delayed'
                ? 'border-orange-600 bg-orange-50 ring-2 ring-orange-200'
                : urgentCounts.pickupDelayed > 0
                  ? 'border-orange-200 bg-orange-50/70 hover:border-orange-400 hover:bg-orange-50'
                  : 'border-slate-200 bg-white hover:border-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-orange-600 px-2 py-0.5 text-[11px] font-bold text-white">
                <Clock className="h-3 w-3" />
                수거지연 (3일+ 미입고)
              </span>
              <span className="text-xl font-extrabold tabular-nums text-orange-800">
                {urgentCounts.pickupDelayed.toLocaleString('ko-KR')}
                <span className="ml-0.5 text-xs font-semibold">건</span>
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-slate-600">
              반품·교환 접수 후 3일 이상 경과했으나 아직 물류 검수 미완료
            </p>
            <div className="mt-2 flex items-center justify-between text-[11px] font-bold text-orange-800 group-hover:underline">
              <span>장기 미입고건 필터</span>
              <span>→</span>
            </div>
          </Link>

          {/* Card 4: 🛑 출고전 취소 차단 · 미회수 송장건 */}
          <Link
            href={buildUrl({ urgent: 'unrecalled_cancel', claimType: '', claimStatus: 'open', page: 1 })}
            data-testid="urgent-card-unrecalled-cancel"
            className={`group flex flex-col justify-between rounded-xl border-2 p-3 transition-all ${
              activeFilters.urgent === 'unrecalled_cancel'
                ? 'border-rose-700 bg-rose-50 ring-2 ring-rose-200'
                : urgentCounts.unrecalledCancel > 0
                  ? 'border-rose-200 bg-rose-50/70 hover:border-rose-400 hover:bg-rose-50'
                  : 'border-slate-200 bg-white hover:border-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-700 px-2 py-0.5 text-[11px] font-bold text-white">
                🛑 출고전 취소 차단 · 미회수
              </span>
              <span className="text-xl font-extrabold tabular-nums text-rose-800">
                {urgentCounts.unrecalledCancel.toLocaleString('ko-KR')}
                <span className="ml-0.5 text-xs font-semibold">건</span>
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-slate-600">
              물류 미회수 또는 몰·사방넷 후속 취소가 미완료된 취소 송장
            </p>
            <div className="mt-2 flex items-center justify-between text-[11px] font-bold text-rose-800 group-hover:underline">
              <span>미회수 송장 확인 · 회수허브</span>
              <span>→</span>
            </div>
          </Link>
        </div>
      </section>

      {/* Unrecalled Cancel Waybills Panel (shown when 4th urgent card is clicked!) */}
      {activeFilters.urgent === 'unrecalled_cancel' && (
        <section
          data-testid="unrecalled-cancel-panel"
          className="rounded-xl border-2 border-rose-300 bg-rose-50/50 p-3.5"
        >
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold text-rose-950">
                🛑 출고전 취소 차단 · 미회수 송장 현황 ({unrecalledCancelItems.length}건)
              </h2>
              <p className="text-xs text-rose-800">
                물류에서 종이 송장을 회수해 스캔·폐기하면 사방넷/쇼핑몰 자동 취소 승인 큐로 전환됩니다.
              </p>
            </div>
            <Link
              href="/shipping/office-recall"
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-rose-800"
            >
              회수송장 스캔·폐기 화면으로 이동
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>
          {unrecalledCancelItems.length > 0 ? (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-rose-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-rose-50 text-[11px] font-bold text-rose-900">
                  <tr>
                    <th className="px-2.5 py-1.5">송장번호</th>
                    <th className="px-2.5 py-1.5">판매처 · 주문/사방넷</th>
                    <th className="px-2.5 py-1.5">상품 / SKU</th>
                    <th className="px-2.5 py-1.5">회수상태</th>
                    <th className="px-2.5 py-1.5">후속 취소</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rose-100">
                  {unrecalledCancelItems.map((item) => (
                    <tr key={item.id} className="hover:bg-rose-50/40">
                      <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">
                        {item.trackingNumber}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span className="font-semibold text-slate-800">{item.marketplaceName}</span>
                        {item.marketplaceOrderId && (
                          <span className="ml-1.5 font-mono text-slate-500">{item.marketplaceOrderId}</span>
                        )}
                      </td>
                      <td className="max-w-[240px] truncate px-2.5 py-1.5 text-slate-700">
                        {item.productName || item.reason || '-'}
                        {item.sku && (
                          <span className="ml-1 font-mono text-[10px] text-slate-500">[{item.sku}]</span>
                        )}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            item.recallStatus === 'pending'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {item.recallStatus === 'pending' ? '물류 미회수' : '회수폐기 완료'}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 text-[11px] text-slate-600">
                        몰:{item.mallCancelStatus} · 사방넷:{item.sabangnetCancelStatus}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-rose-700">미회수 취소 송장이 없습니다.</p>
          )}
        </section>
      )}

      {/* 3. One-Click KPI Type/Stage Tabs + Marketplace Mini-Chip Bar + Unified Search */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs">
        {/* Primary KPI Tabs */}
        <div
          role="tablist"
          aria-label="클레임 유형 및 진행단계 탭"
          data-testid="claims-kpi-tabs"
          className="flex flex-wrap items-center gap-1.5"
        >
          <Link
            href={buildUrl({ claimType: '', claimStatus: 'open', urgent: '', page: 1 })}
            role="tab"
            aria-selected={isOpenAllTab}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
              isOpenAllTab
                ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <span>진행중 전체 (기본)</span>
            <span className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${isOpenAllTab ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-800'}`}>
              {typeCounts.openTotal.toLocaleString('ko-KR')}
            </span>
          </Link>

          <Link
            href={buildUrl({ claimType: 'return', claimStatus: 'open', urgent: '', page: 1 })}
            role="tab"
            aria-selected={isReturnTab}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
              isReturnTab
                ? 'border-amber-600 bg-amber-600 text-white shadow-xs'
                : 'border-amber-200 bg-amber-50/70 text-amber-900 hover:bg-amber-100'
            }`}
          >
            <span>반품</span>
            <span className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${isReturnTab ? 'bg-white/20 text-white' : 'bg-amber-200/80 text-amber-950'}`}>
              {typeCounts.returnOpen.toLocaleString('ko-KR')}
            </span>
          </Link>

          <Link
            href={buildUrl({ claimType: 'exchange', claimStatus: 'open', urgent: '', page: 1 })}
            role="tab"
            aria-selected={isExchangeTab}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
              isExchangeTab
                ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                : 'border-indigo-200 bg-indigo-50/70 text-indigo-900 hover:bg-indigo-100'
            }`}
          >
            <span>교환</span>
            <span className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${isExchangeTab ? 'bg-white/20 text-white' : 'bg-indigo-200/80 text-indigo-950'}`}>
              {typeCounts.exchangeOpen.toLocaleString('ko-KR')}
            </span>
          </Link>

          <Link
            href={buildUrl({ claimType: 'cancel', claimStatus: 'open', urgent: '', page: 1 })}
            role="tab"
            aria-selected={isCancelTab}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
              isCancelTab
                ? 'border-rose-600 bg-rose-600 text-white shadow-xs'
                : 'border-rose-200 bg-rose-50/70 text-rose-900 hover:bg-rose-100'
            }`}
          >
            <span>취소</span>
            <span className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${isCancelTab ? 'bg-white/20 text-white' : 'bg-rose-200/80 text-rose-950'}`}>
              {typeCounts.cancelOpen.toLocaleString('ko-KR')}
            </span>
          </Link>

          <Link
            href={buildUrl({ claimType: '', claimStatus: 'open', urgent: 'issue_or_fee', page: 1 })}
            role="tab"
            aria-selected={isIssueTab}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
              isIssueTab
                ? 'border-red-600 bg-red-600 text-white shadow-xs'
                : 'border-red-200 bg-red-50/70 text-red-800 hover:bg-red-100'
            }`}
          >
            <span>🚨 문제·특이건</span>
            <span className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${isIssueTab ? 'bg-white/20 text-white' : 'bg-red-200/80 text-red-900'}`}>
              {urgentCounts.issueOrFee.toLocaleString('ko-KR')}
            </span>
          </Link>

          <Link
            href={buildUrl({ claimType: '', claimStatus: 'completed', urgent: '', page: 1 })}
            role="tab"
            aria-selected={isCompletedTab}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
              isCompletedTab
                ? 'border-emerald-700 bg-emerald-700 text-white shadow-xs'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <span>처리완료(종결)</span>
            <span className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${isCompletedTab ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'}`}>
              {typeCounts.completedTotal.toLocaleString('ko-KR')}
            </span>
          </Link>

          {/* Compact Status Step Drilldown Pills (접수 → 진행중 → 완료 | 반려 · 철회) */}
          <div className="ml-auto flex flex-wrap items-center gap-1 text-[11px]" aria-label="세부 상태 필터">
            {CLAIM_MAIN_STATUS_STEPS.map((step) => {
              const active = !activeFilters.urgent && activeFilters.claimStatus === step.value
              return (
                <Link
                  key={step.value}
                  href={buildUrl({ claimStatus: step.value, urgent: '', page: 1 })}
                  className={`rounded-full border px-2 py-0.5 font-semibold transition ${
                    active ? step.activeClass : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {step.label} {statusCounts[step.value].toLocaleString('ko-KR')}
                </Link>
              )
            })}
            <span className="mx-0.5 text-slate-300">|</span>
            {CLAIM_EXCEPTION_STATUS_STEPS.map((step) => {
              const active = !activeFilters.urgent && activeFilters.claimStatus === step.value
              return (
                <Link
                  key={step.value}
                  href={buildUrl({ claimStatus: step.value, urgent: '', page: 1 })}
                  className={`rounded-full border px-2 py-0.5 font-semibold transition ${
                    active ? step.activeClass : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                  }`}
                >
                  {step.label} {statusCounts[step.value].toLocaleString('ko-KR')}
                </Link>
              )
            })}
          </div>
        </div>

        {/* Marketplace Active Count Mini-Chip Bar */}
        <div
          aria-label="쇼핑몰별 활성 건수 필터"
          data-testid="claims-marketplace-chips"
          className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5"
        >
          <Link
            href={buildUrl({ marketplace: '', page: 1 })}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
              !activeFilters.marketplace
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <span>전체 몰</span>
            <span className="tabular-nums opacity-85">{totalOpenAllMalls.toLocaleString('ko-KR')}</span>
          </Link>
          {activeMktChips.map((m) => {
            const active = activeFilters.marketplace === m.value
            return (
              <Link
                key={m.value}
                href={buildUrl({ marketplace: active ? '' : m.value, page: 1 })}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                  active
                    ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/50'
                }`}
              >
                <span>{m.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-extrabold tabular-nums ${
                    active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {m.openCount}
                </span>
              </Link>
            )
          })}
        </div>

        {/* Unified Search Bar */}
        <form
          action="/orders/claims"
          className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5"
        >
          {activeFilters.claimType && (
            <input type="hidden" name="claimType" value={activeFilters.claimType} />
          )}
          {activeFilters.claimStatus && activeFilters.claimStatus !== 'open' && (
            <input type="hidden" name="claimStatus" value={activeFilters.claimStatus} />
          )}
          {activeFilters.urgent && (
            <input type="hidden" name="urgent" value={activeFilters.urgent} />
          )}
          {activeFilters.marketplace && (
            <input type="hidden" name="marketplace" value={activeFilters.marketplace} />
          )}

          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <input
              type="text"
              name="search"
              defaultValue={activeFilters.search ?? ''}
              placeholder="주문번호 · 사방넷번호 · 운송장번호 · SKU · 상품명 통합 검색"
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/50 pr-3 pl-9 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <select
            name="sort"
            aria-label="정렬 순서"
            defaultValue={activeFilters.sort}
            className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700"
          >
            <option value="open_first">접수→진행중 우선</option>
            <option value="latest">최신 접수순</option>
          </select>

          <button
            type="submit"
            className="h-9 rounded-lg bg-slate-900 px-4 text-xs font-extrabold text-white hover:bg-slate-800"
          >
            검색
          </button>

          <span className="ml-auto text-xs font-semibold tabular-nums text-slate-500">
            조회 <strong className="text-slate-900">{total.toLocaleString('ko-KR')}</strong>건
          </span>
        </form>
      </section>

      {/* 4. High-Density 6-Column Claims List + Right Split/Slide Detail Workspace */}
      <div
        className={`grid grid-cols-1 gap-3 ${
          selectedClaim ? 'xl:grid-cols-12' : ''
        }`}
      >
        {/* Main 6-Column Table */}
        <div
          className={`min-w-0 space-y-3 ${
            selectedClaim ? 'xl:col-span-7' : ''
          }`}
        >
          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white py-16 text-center text-sm text-slate-500">
              조건에 해당하는 클레임이 없습니다.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
              <table className="w-full text-left text-xs" data-testid="claims-control-table">
                <thead className="border-b bg-slate-50 text-[11px] font-bold text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 whitespace-nowrap">유형 · 경과일</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">판매처 · 주문/사방넷</th>
                    <th className="px-3 py-2.5">상품 · 옵션 · SKU · 수량</th>
                    <th className="px-3 py-2.5">사유 · 귀책 · 배송비</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">송장 현황</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">3중 처리 상태</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((claim) => {
                    const isSelected = selectedId === claim.id
                    const elapsedDays = computeElapsedDays(claim.requestedAt)
                    const fault = classifyClaimFaultAndFee({
                      reason: claim.originalReason ?? claim.reason,
                      faultType: claim.faultType,
                      reasonCategory: claim.reasonCategory,
                      warehouseInspectionStatus: claim.linkedRecall?.warehouseInspectionStatus,
                      warehouseIssueTags: claim.linkedRecall?.warehouseIssueTags,
                      inspection: claim.inspection,
                    })
                    const stages = deriveTripleStagesAndPipeline({
                      claimType: claim.claimType,
                      claimStatus: claim.claimStatus,
                      requestedAt: claim.requestedAt,
                      inspection: claim.inspection,
                      workflow: claim.workflow,
                      recall: claim.linkedRecall,
                    })

                    return (
                      <tr
                        key={claim.id}
                        data-testid={`claim-row-${claim.id}`}
                        onClick={() => setSelectedId(claim.id)}
                        className={`cursor-pointer align-top transition ${
                          isSelected
                            ? 'bg-indigo-50/80 ring-1 ring-inset ring-indigo-300'
                            : stages.logisticsStage === 'issue'
                              ? 'bg-red-50/30 hover:bg-red-50/60'
                              : 'hover:bg-slate-50/80'
                        }`}
                      >
                        {/* Col 1: Type + Requested Date + D+N */}
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-extrabold ${
                                CLAIM_TYPE_BADGE_CLASSES[claim.claimType]
                              }`}
                            >
                              {CLAIM_TYPE_LABELS[claim.claimType]}
                            </span>
                            <div className="flex items-center gap-1 text-[11px] text-slate-500">
                              <span>{formatMmDd(claim.requestedAt)}</span>
                              <span
                                className={`rounded px-1 py-0.2 text-[10px] font-bold tabular-nums ${
                                  elapsedDays >= 3 && claim.claimStatus !== 'completed'
                                    ? 'bg-orange-100 text-orange-800'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                D+{elapsedDays}
                              </span>
                            </div>
                            <span className="text-[10px] font-semibold text-slate-500">
                              {CLAIM_STATUS_LABELS[claim.claimStatus]}
                            </span>
                          </div>
                        </td>

                        {/* Col 2: Marketplace + Copyable Order / Sabangnet ID */}
                        <td className="px-3 py-2.5 max-w-[180px]">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-800">
                              {claim.marketplaceName}
                            </span>
                            {!claim.orderId && (
                              <span className="rounded bg-slate-100 px-1 py-0.2 text-[9px] font-semibold text-slate-500">
                                원주문 미연동
                              </span>
                            )}
                          </div>
                          {claim.marketplaceOrderId && (
                            <div className="mt-1 flex items-center gap-1">
                              <span className="truncate font-mono text-[11px] font-semibold text-slate-700">
                                {claim.marketplaceOrderId}
                              </span>
                              <button
                                type="button"
                                aria-label={`주문번호 ${claim.marketplaceOrderId} 복사`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleCopy(claim.marketplaceOrderId!)
                                }}
                                className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                              >
                                {copiedId === claim.marketplaceOrderId ? (
                                  <Check className="h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                          )}
                          {claim.sabangnetOrderId && (
                            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                              사방넷 {claim.sabangnetOrderId}
                            </div>
                          )}
                        </td>

                        {/* Col 3: Product + Option + SKU + Qty */}
                        <td data-no-translate className="px-3 py-2.5 max-w-[230px]">
                          <div className="line-clamp-2 font-bold text-slate-900">
                            {claim.productName || '(상품명 미기재)'}
                          </div>
                          {claim.optionName && (
                            <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">
                              {claim.optionName}
                            </div>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {claim.sku && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-slate-700">
                                {claim.sku}
                              </span>
                            )}
                            <span className="rounded bg-sky-50 px-1.5 py-0.2 font-mono text-[10px] font-extrabold text-sky-800">
                              ×{claim.quantity}
                            </span>
                            {claim.warehouseLocation && (
                              <span className="rounded bg-teal-50 px-1.5 py-0.2 font-mono text-[10px] font-bold text-teal-800">
                                {claim.warehouseLocation}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Col 4: Reason + Fault + Shipping Fee */}
                        <td className="px-3 py-2.5 max-w-[240px]">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                                fault.needsFeeManualCheck
                                  ? 'bg-red-100 text-red-800 ring-1 ring-red-300'
                                  : fault.customerClaimsSellerFault
                                    ? 'bg-orange-100 text-orange-900'
                                    : fault.reasonCategory === 'buyer_remorse'
                                      ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                                      : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {fault.reasonBadgeLabel}
                            </span>
                            {claim.media.length > 0 && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.2 text-[10px] font-bold text-indigo-700">
                                📷 {claim.media.length}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-600">
                            {claim.originalReason || claim.reason || '-'}
                          </p>
                          <div className="mt-0.5 text-[10px] font-medium text-slate-500">
                            {fault.shippingFeeNote}
                          </div>
                        </td>

                        {/* Col 5: Tracking Numbers */}
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="space-y-1 font-mono text-[10px]">
                            {claim.originalTrackingNumber && (
                              <div className="flex items-center gap-1 text-slate-700">
                                <span className="rounded bg-slate-100 px-1 font-sans font-semibold text-slate-500">
                                  원
                                </span>
                                <span>{claim.originalTrackingNumber}</span>
                              </div>
                            )}
                            {claim.returnTrackingNumber && (
                              <div className="flex items-center gap-1 font-bold text-amber-800">
                                <span className="rounded bg-amber-100 px-1 font-sans font-bold text-amber-900">
                                  회수
                                </span>
                                <span>{claim.returnTrackingNumber}</span>
                              </div>
                            )}
                            {claim.reshipTrackingNumber && (
                              <div className="flex items-center gap-1 font-bold text-indigo-800">
                                <span className="rounded bg-indigo-100 px-1 font-sans font-bold text-indigo-900">
                                  재발송
                                </span>
                                <span>{claim.reshipTrackingNumber}</span>
                              </div>
                            )}
                            {!claim.originalTrackingNumber
                              && !claim.returnTrackingNumber
                              && !claim.reshipTrackingNumber && (
                                <span className="font-sans text-slate-400">송장 미등록</span>
                              )}
                          </div>
                        </td>

                        {/* Col 6: Triple Processing Status Badges */}
                        <td className="px-3 py-2.5">
                          <TripleStageBadges
                            logistics={stages.logisticsStage}
                            mall={stages.mallStage}
                            sabangnet={stages.sabangnetStage}
                            compact
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600">
              <span>
                {((page - 1) * pageSize + 1).toLocaleString('ko-KR')}–
                {Math.min(page * pageSize, total).toLocaleString('ko-KR')} /{' '}
                {total.toLocaleString('ko-KR')}건
              </span>
              <div className="flex items-center gap-1.5">
                <Link
                  href={buildUrl({ page: Math.max(1, page - 1) })}
                  aria-disabled={page <= 1}
                  className={`rounded-md border px-2.5 py-1 font-semibold ${
                    page <= 1 ? 'pointer-events-none opacity-40' : 'hover:bg-slate-50'
                  }`}
                >
                  이전
                </Link>
                <span className="px-2 font-bold tabular-nums">
                  {page} / {totalPages}
                </span>
                <Link
                  href={buildUrl({ page: Math.min(totalPages, page + 1) })}
                  aria-disabled={page >= totalPages}
                  className={`rounded-md border px-2.5 py-1 font-semibold ${
                    page >= totalPages ? 'pointer-events-none opacity-40' : 'hover:bg-slate-50'
                  }`}
                >
                  다음
                </Link>
              </div>
            </div>
          )}
        </div>

        {/* Right Split / Slide-Over Detail Workspace (Fullscreen Sheet on < lg) */}
        {selectedClaim && selectedStages && selectedFault && (
          <aside
            aria-label="클레임 상세 워크스페이스"
            data-testid="claim-detail-drawer"
            className="fixed inset-0 z-50 flex flex-col space-y-3 overflow-y-auto bg-white p-3.5 pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:static lg:z-auto lg:rounded-xl lg:border-2 lg:border-indigo-200 lg:p-4 lg:pb-4 lg:shadow-md xl:col-span-5 xl:sticky xl:top-3 xl:max-h-[calc(100vh-2rem)]"
          >
            {/* Mobile Sheet Back Bar (< lg) */}
            <div className="sticky top-0 z-20 -mx-3.5 -mt-3.5 mb-1 flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur lg:hidden">
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 active:bg-slate-200"
              >
                ← 목록으로
              </button>
              <span className="min-w-0 truncate text-xs font-bold text-slate-700">
                {selectedClaim.marketplaceName} · {CLAIM_TYPE_LABELS[selectedClaim.claimType]}
              </span>
              <span className="w-12" />
            </div>

            {/* Header */}
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded border px-2 py-0.5 text-xs font-extrabold ${
                      CLAIM_TYPE_BADGE_CLASSES[selectedClaim.claimType]
                    }`}
                  >
                    {CLAIM_TYPE_LABELS[selectedClaim.claimType]}
                  </span>
                  <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-bold text-white">
                    {selectedClaim.marketplaceName}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                    {CLAIM_STATUS_LABELS[selectedClaim.claimStatus]}
                  </span>
                  {!selectedClaim.orderId && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      원주문 미연동
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  {selectedClaim.marketplaceOrderId && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(selectedClaim.marketplaceOrderId!)}
                      className="inline-flex items-center gap-1 font-mono font-bold text-slate-800 hover:text-indigo-700"
                    >
                      <span>{selectedClaim.marketplaceOrderId}</span>
                      <Copy className="h-3 w-3 text-slate-400" />
                    </button>
                  )}
                  {selectedClaim.sabangnetOrderId && (
                    <span className="font-mono text-[11px] text-slate-500">
                      사방넷: {selectedClaim.sabangnetOrderId}
                    </span>
                  )}
                  <span className="text-[11px] text-slate-400">
                    접수 {formatKstDateTime(selectedClaim.requestedAt)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                {selectedClaim.sourceUrl && (
                  <a
                    href={selectedClaim.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-800 hover:bg-indigo-100"
                  >
                    몰 열기 <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setOrderModalTarget({
                      orderId: selectedClaim.orderId,
                      fallback: {
                        marketplaceName: selectedClaim.marketplaceName,
                        marketplaceOrderId: selectedClaim.marketplaceOrderId,
                        marketplaceReferenceId: selectedClaim.marketplaceClaimId,
                        productName: selectedClaim.productName,
                        optionName: selectedClaim.optionName,
                        buyerName: maskCustomerName(selectedClaim.buyerName),
                        recipientName: maskCustomerName(selectedClaim.recipientName),
                        requestedAt: selectedClaim.requestedAt,
                        description: selectedClaim.originalReason,
                        processingMemo: selectedClaim.processingMemo,
                        trackingNumber: selectedClaim.originalTrackingNumber,
                        carrierName: selectedClaim.originalCarrier,
                      },
                    })
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  원주문
                </button>
                <button
                  type="button"
                  aria-label="상세 패널 닫기"
                  onClick={() => setSelectedId(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Product & Exchange Reship Stock / Warehouse Location Card */}
            <div
              data-testid="claim-detail-stock-location"
              className={`rounded-xl border p-3 ${
                selectedClaim.claimType === 'exchange'
                  ? 'border-indigo-200 bg-indigo-50/50'
                  : 'border-slate-200 bg-slate-50/70'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-extrabold text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <Package className="h-3.5 w-3.5 text-indigo-600" />
                  {selectedClaim.claimType === 'exchange'
                    ? '교환 재발송 대상 SKU · 가용재고 & 창고위치'
                    : '클레임 상품 · SKU · 창고위치 & 가용재고'}
                </span>
                <span className="font-mono text-sky-800">×{selectedClaim.quantity}</span>
              </div>
              <div data-no-translate className="mt-1 text-xs font-extrabold text-slate-900">
                {selectedClaim.productName || '(상품명 미기재)'}
              </div>
              {selectedClaim.optionName && (
                <div className="text-[11px] text-slate-600">{selectedClaim.optionName}</div>
              )}

              <div className="mt-2 grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-[10px] font-semibold text-slate-500">SKU</div>
                  <div className="truncate font-mono text-xs font-bold text-slate-800">
                    {selectedClaim.sku || '-'}
                  </div>
                </div>
                <div className="rounded-lg border border-teal-200 bg-teal-50/80 px-2.5 py-1.5">
                  <div className="flex items-center gap-0.5 text-[10px] font-bold text-teal-800">
                    <MapPin className="h-3 w-3" />
                    창고 로케이션
                  </div>
                  <div className="font-mono text-xs font-extrabold text-teal-950">
                    {selectedClaim.warehouseLocation || '위치 미지정'}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1.5">
                  <div className="flex items-center gap-0.5 text-[10px] font-bold text-emerald-800">
                    <Box className="h-3 w-3" />
                    현재 가용재고
                  </div>
                  <div className="text-xs font-extrabold tabular-nums text-emerald-900">
                    {selectedClaim.availableStock !== null
                      ? `${selectedClaim.availableStock.toLocaleString('ko-KR')}개`
                      : '미연동'}
                  </div>
                </div>
              </div>

              {/* Tracking Links */}
              {(selectedClaim.originalTrackingNumber
                || selectedClaim.returnTrackingNumber
                || selectedClaim.reshipTrackingNumber) && (
                <div className="mt-2 flex flex-wrap gap-1.5 pt-1 text-[11px]">
                  {selectedClaim.originalTrackingNumber && (
                    <a
                      href={buildCarrierTrackingUrl(selectedClaim.originalTrackingNumber, selectedClaim.originalCarrier) ?? '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 font-mono font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Truck className="h-3 w-3" />
                      원송장 {selectedClaim.originalTrackingNumber}
                    </a>
                  )}
                  {selectedClaim.returnTrackingNumber && (
                    <a
                      href={buildCarrierTrackingUrl(selectedClaim.returnTrackingNumber) ?? '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono font-bold text-amber-900 hover:bg-amber-100"
                    >
                      회수송장 {selectedClaim.returnTrackingNumber}
                    </a>
                  )}
                  {selectedClaim.reshipTrackingNumber && (
                    <a
                      href={buildCarrierTrackingUrl(selectedClaim.reshipTrackingNumber) ?? '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-mono font-bold text-indigo-900 hover:bg-indigo-100"
                    >
                      교환재발송 {selectedClaim.reshipTrackingNumber}
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Verbatim Customer Reason + Media Lightbox */}
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-xs font-extrabold text-slate-800">고객 클레임 원문</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                    selectedFault.customerClaimsSellerFault
                      ? 'bg-red-100 text-red-800'
                      : 'bg-emerald-100 text-emerald-900'
                  }`}
                >
                  {selectedFault.reasonBadgeLabel}
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-white p-2.5 text-xs leading-relaxed text-slate-800">
                {selectedClaim.originalReason || selectedClaim.reason || '등록된 고객 사유가 없습니다.'}
              </p>
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>{selectedFault.shippingFeeNote}</span>
                {selectedClaim.buyerName && (
                  <span>구매자: {maskCustomerName(selectedClaim.buyerName)}</span>
                )}
              </div>
              {selectedClaim.media.length > 0 && (
                <ClaimMediaViewer
                  media={selectedClaim.media}
                  title="고객·물류 첨부 사진/영상"
                  compact
                />
              )}
            </div>

            {/* Warehouse Physical Inspection Result / Inline Quick Action */}
            {selectedClaim.claimType !== 'cancel' && (
              <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-sky-950">물류 실물 검수 현황</span>
                  <Link
                    href={`/cs?search=${encodeURIComponent(
                      selectedClaim.marketplaceOrderId ?? selectedClaim.marketplaceClaimId,
                    )}`}
                    className="text-[11px] font-bold text-sky-700 hover:underline"
                  >
                    상품검수/CS 전체화면 →
                  </Link>
                </div>

                {selectedClaim.linkedRecall?.warehouseInspectionStatus === 'normal_remorse'
                || selectedClaim.linkedRecall?.warehouseInspectionStatus === 'issue_flagged'
                || selectedClaim.inspection?.status === 'done' ? (
                  <div className="rounded-lg border border-white bg-white p-2.5 text-xs space-y-1">
                    <TripleStageBadges
                      logistics={selectedStages.logisticsStage}
                      mall={selectedStages.mallStage}
                      sabangnet={selectedStages.sabangnetStage}
                    />
                    {selectedClaim.linkedRecall?.warehouseIssueTags
                      && selectedClaim.linkedRecall.warehouseIssueTags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {selectedClaim.linkedRecall.warehouseIssueTags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-800"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    {(selectedClaim.linkedRecall?.warehouseMemo || selectedClaim.inspection?.memo) && (
                      <p className="text-slate-700">
                        현장 메모:{' '}
                        <strong>
                          {selectedClaim.linkedRecall?.warehouseMemo || selectedClaim.inspection?.memo}
                        </strong>
                      </p>
                    )}
                    {selectedClaim.inspection?.status === 'done' && (
                      <p className="text-[11px] text-slate-500">
                        판정: {CLAIM_INSPECTION_VERDICT_LABELS[selectedClaim.inspection.verdict]} (
                        {CLAIM_INSPECTION_FAULT_LABELS[selectedClaim.inspection.faultParty]})
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {inlineFaultWarning && (
                      <div
                        role="alert"
                        className="rounded-lg border border-amber-400 bg-amber-50 p-2.5 text-xs text-amber-950"
                      >
                        <div className="font-extrabold text-amber-900">{inlineFaultWarning}</div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setInlineFaultWarning(null)
                              setShowInlineIssueForm(true)
                              setInlineIssueTags((prev) =>
                                prev.includes('fault_dispute') ? prev : [...prev, 'fault_dispute'],
                              )
                            }}
                            className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white"
                          >
                            귀책분쟁 보류로 전환
                          </button>
                          <button
                            type="button"
                            disabled={inlineInspectBusy}
                            onClick={() => void handleInlineInspect('normal_remorse', true)}
                            className="rounded border border-emerald-600 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-800"
                          >
                            단순변심 정상 확정
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={inlineInspectBusy || !canEditClaims}
                        onClick={() => void handleInlineInspect('normal_remorse', false)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        정상입고 완료
                      </button>
                      <button
                        type="button"
                        disabled={inlineInspectBusy || !canEditClaims}
                        onClick={() => setShowInlineIssueForm((v) => !v)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-600 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-red-600 disabled:opacity-50"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        문제있음 · 보류
                      </button>
                    </div>

                    {showInlineIssueForm && (
                      <div className="space-y-2 rounded-lg border border-red-200 bg-red-50/70 p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {ISSUE_TAG_CHIPS.map((tag) => {
                            const active = inlineIssueTags.includes(tag.code)
                            return (
                              <button
                                key={tag.code}
                                type="button"
                                onClick={() =>
                                  setInlineIssueTags((prev) =>
                                    prev.includes(tag.code)
                                      ? prev.filter((c) => c !== tag.code)
                                      : [...prev, tag.code],
                                  )
                                }
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                  active
                                    ? 'border-red-700 bg-red-600 text-white'
                                    : 'border-red-200 bg-white text-red-900'
                                }`}
                              >
                                {tag.label}
                              </button>
                            )
                          })}
                        </div>
                        <input
                          type="text"
                          value={inlineWhMemo}
                          onChange={(e) => setInlineWhMemo(e.target.value)}
                          placeholder="현장 문제 메모 입력..."
                          className="w-full rounded border border-red-200 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          disabled={inlineInspectBusy || !canEditClaims}
                          onClick={() => void handleInlineInspect('issue_flagged', false)}
                          className="w-full rounded-lg bg-red-700 py-1.5 text-xs font-extrabold text-white hover:bg-red-800 disabled:opacity-50"
                        >
                          문제건 보류 확정
                        </button>
                      </div>
                    )}

                    {inlineInspectMsg && (
                      <p
                        className={`text-[11px] font-semibold ${
                          inlineInspectMsg.tone === 'ok' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {inlineInspectMsg.text}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 5-Step Processing Timeline */}
            <ClaimPipelineStepper steps={selectedStages.steps} title="5단계 처리 타임라인" />

            {/* CS Memo Save + Status Transitions + Workflow Editor */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="claim-drawer-memo" className="font-bold text-slate-700">
                    담당자 CS 처리 메모
                  </label>
                  {memoFeedback && (
                    <span className="text-[11px] font-semibold text-emerald-700">
                      {memoFeedback}
                    </span>
                  )}
                </div>
                <textarea
                  id="claim-drawer-memo"
                  aria-label="처리 메모"
                  value={memoDraft}
                  onChange={(e) => setMemoDraft(e.target.value)}
                  rows={2}
                  placeholder="수거 예약번호, 반품배송비 협의, 재발송 송장 메모..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={memoSaving || !canEditClaims}
                    onClick={() => void handleSaveMemo()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {memoSaving ? '저장 중' : '메모 저장'}
                  </button>
                </div>
              </div>

              {/* Status Transitions */}
              {selectedClaim.claimType !== 'cancel' && (
                <div className="space-y-1.5 border-t border-slate-200 pt-2.5">
                  <div className="text-xs font-bold text-slate-700">클레임 상태 변경</div>
                  {(() => {
                    const transitions = getClaimRowTransitions(selectedClaim.claimStatus)
                    const isInspectionDone =
                      selectedClaim.inspection?.status === 'done'
                      || selectedClaim.linkedRecall?.warehouseInspectionStatus === 'normal_remorse'
                      || selectedClaim.linkedRecall?.warehouseInspectionStatus === 'issue_flagged'
                    return (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {transitions.mainSteps.map((st) => {
                          const blocked = st === 'completed' && !isInspectionDone
                          return (
                            <button
                              key={st}
                              type="button"
                              disabled={statusUpdating || !canEditClaims || blocked}
                              title={blocked ? INSPECTION_REQUIRED_MESSAGE : undefined}
                              onClick={() => void handleStatusChange(st)}
                              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition disabled:opacity-45 ${
                                st === 'completed'
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : st === 'processing'
                                    ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                                    : 'bg-amber-100 text-amber-900 hover:bg-amber-200'
                              }`}
                            >
                              {CLAIM_STATUS_LABELS[st]}
                            </button>
                          )
                        })}
                        <span className="mx-1 text-slate-300">|</span>
                        {transitions.exceptionSteps.map((ex) => (
                          <button
                            key={ex}
                            type="button"
                            disabled={statusUpdating || !canEditClaims}
                            onClick={() => void handleStatusChange(ex)}
                            className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-45 ${
                              ex === 'rejected'
                                ? 'bg-rose-100 text-rose-800 hover:bg-rose-200'
                                : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                            }`}
                          >
                            {CLAIM_STATUS_LABELS[ex]}
                          </button>
                        ))}
                      </div>
                    )
                  })()}
                  {statusError && (
                    <p role="alert" className="text-[11px] font-semibold text-rose-700">
                      {statusError}
                    </p>
                  )}
                </div>
              )}

              {/* Workflow Editor */}
              <div className="border-t border-slate-200 pt-2.5">
                <div className="mb-1.5 text-xs font-bold text-slate-700">
                  물류 · 담당자 · 쇼핑몰 처리 기록
                </div>
                <ClaimWorkflowEditor id={selectedClaim.id} workflow={selectedClaim.workflow} />
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Order Detail Modal */}
      <CsOrderDetailModal
        open={Boolean(orderModalTarget)}
        onClose={() => setOrderModalTarget(null)}
        orderId={orderModalTarget?.orderId ?? null}
        fallback={orderModalTarget?.fallback ?? null}
      />
    </div>
  )
}
