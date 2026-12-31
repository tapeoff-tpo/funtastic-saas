'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  Barcode,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  History,
  MapPin,
  Package,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Truck,
} from 'lucide-react'
import { ClaimMediaViewer, type ClaimMediaItem } from '@/components/cs/claim-media-viewer'
import {
  ClaimPipelineStepper,
  TripleStageBadges,
} from '@/components/cs/claim-pipeline-stepper'
import { ClaimInspectionPanel } from '@/components/cs/claim-inspection-panel'
import { ClaimWorkflowEditor } from '@/components/cs/claim-workflow-editor'
import { ManualRegistration } from '@/components/cs/manual-registration'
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
  resolveClaimSourceUrl,
  type LinkedRecallSummary,
} from '@/lib/cs/claims-presentation'
import type { ClaimInspectionRecord } from '@/lib/cs/claim-inspection'
import type { ClaimWorkflow } from '@/lib/cs/claim-workflow'
import type { OfficeRecallHubItem } from '@/lib/shipping/office-recall-hub'
import {
  playErrorBuzzer,
  playSuccessChime,
  speakScanMessage,
  unlockScanAudio,
} from '@/lib/shipping/scan-audio'
import { updateClaimMemo } from '@/lib/orders/claims-actions'

export interface SerializableWarehouseClaimItem {
  /** Stable unique row key: claim:<uuid> or recall:<uuid> */
  key: string
  claimId: string | null
  recallId: string | null
  orderId: string | null
  claimType: 'return' | 'exchange'
  claimStatus: string
  marketplaceId: string
  marketplaceName: string
  marketplaceClaimId: string | null
  marketplaceOrderId: string | null
  sabangnetOrderId: string | null
  productName: string | null
  optionName: string | null
  sku: string | null
  quantity: number
  warehouseLocation: string | null
  availableStock: number | null
  originalTrackingNumber: string | null
  originalCarrier: string | null
  returnTrackingNumber: string | null
  reshipTrackingNumber: string | null
  buyerName: string | null
  recipientName: string | null
  reason: string | null
  originalReason: string | null
  processingMemo: string | null
  faultType: string | null
  reasonCategory: string | null
  sourceUrl: string | null
  requestedAt: string
  updatedAt: string
  images: string[]
  media: ClaimMediaItem[]
  inspection: ClaimInspectionRecord | null
  workflow: ClaimWorkflow | null
  linkedRecall: LinkedRecallSummary | null
}

type KpiFilterKey =
  | 'pending_inspection'
  | 'inspected_today'
  | 'normal_remorse'
  | 'issue_hold'
  | 'restock'

const ISSUE_TAG_CHIPS = [
  { code: 'damaged_defective', label: '파손·불량' },
  { code: 'used_or_missing_parts', label: '사용흔적·구성품누락' },
  { code: 'wrong_item_or_qty', label: '수량·상품불일치' },
  { code: 'fault_dispute', label: '귀책분쟁' },
  { code: 'fee_manual_check', label: '배송비확인' },
  { code: 'other_issue', label: '기타' },
] as const

function getKstTodayYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function isIsoOnKstDate(iso: string | null | undefined, targetYmd: string): boolean {
  if (!iso) return false
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return false
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
  return ymd === targetYmd
}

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

function recallToLinkedSummary(r: OfficeRecallHubItem): LinkedRecallSummary {
  return {
    id: r.id,
    trackingNumber: r.trackingNumber,
    warehouseInspectionStatus: r.warehouseInspectionStatus,
    warehouseInspectedAt: r.warehouseInspectedAt,
    warehouseInspectedByLabel: r.warehouseInspectedByLabel,
    warehouseIssueTags: r.warehouseIssueTags,
    warehouseMemo: r.warehouseMemo,
    warehouseMediaUrls: r.warehouseMediaUrls,
    restockEligible: r.restockEligible,
    siteProcessStatus: r.siteProcessStatus,
    siteProcessedAt: r.siteProcessedAt,
    siteProcessNote: r.siteProcessNote,
    sabangnetClaimStatus: r.sabangnetClaimStatus,
    sabangnetClaimProcessedAt: r.sabangnetClaimProcessedAt,
    restockStatus: r.restockStatus,
    exchangeReturnStatus: r.exchangeReturnStatus,
    customerMedia: r.customerMedia,
  }
}

function recallToWorkstationItem(r: OfficeRecallHubItem): SerializableWarehouseClaimItem {
  const firstItem = r.items[0]
  const media: ClaimMediaItem[] = [
    ...(r.customerMedia ?? []).map((m) => ({
      url: m.url,
      kind: m.kind,
      label: m.label,
      source: 'customer' as const,
    })),
    ...(r.warehouseMediaUrls ?? []).map((url) => ({
      url,
      kind: /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url) ? ('video' as const) : ('image' as const),
      label: '물류 검수 증빙',
      source: 'warehouse' as const,
    })),
  ]

  return {
    key: r.linkedClaimId ? `claim:${r.linkedClaimId}` : `recall:${r.id}`,
    claimId: r.linkedClaimId ?? null,
    recallId: r.id,
    orderId: r.orderId ?? null,
    claimType: r.claimType === 'exchange' ? 'exchange' : 'return',
    claimStatus: r.exchangeReturnStatus === 'completed' ? 'completed' : 'processing',
    marketplaceId: r.marketplaceId ?? 'external',
    marketplaceName: r.marketplaceName,
    marketplaceClaimId: null,
    marketplaceOrderId: r.marketplaceOrderId ?? null,
    sabangnetOrderId: r.sabangnetOrderId ?? null,
    productName: firstItem?.productName ?? r.classificationReason,
    optionName: firstItem?.optionName ?? null,
    sku: firstItem?.sku ?? null,
    quantity: firstItem?.quantity ?? 1,
    warehouseLocation: r.warehouseLocation ?? firstItem?.warehouseLocation ?? null,
    availableStock: firstItem?.availableStock ?? null,
    originalTrackingNumber: null,
    originalCarrier: null,
    returnTrackingNumber: r.trackingNumber,
    reshipTrackingNumber: null,
    buyerName: null,
    recipientName: null,
    reason: r.customerClaimReason ?? r.classificationReason,
    originalReason: r.customerClaimReason ?? r.classificationReason,
    processingMemo: r.warehouseMemo ?? null,
    faultType: r.customerClaimsSellerFault ? 'seller' : null,
    reasonCategory: null,
    sourceUrl: resolveClaimSourceUrl({ marketplaceId: r.marketplaceId }),
    requestedAt: r.recalledAt ?? r.createdAt,
    updatedAt: r.updatedAt,
    images: media.filter((m) => m.kind === 'image').map((m) => m.url),
    media,
    inspection: null,
    workflow: null,
    linkedRecall: recallToLinkedSummary(r),
  }
}

interface RecentScanChip {
  key: string
  trackingNumber: string
  label: string
  scannedAt: string
}

interface WarehouseCsWorkstationProps {
  initialItems: SerializableWarehouseClaimItem[]
  marketplaces: Array<{ value: string; label: string }>
  initialSearch?: string
  initialMarketplace?: string
  canEdit: boolean
  showManualRegistration: boolean
}

export function WarehouseCsWorkstation({
  initialItems,
  marketplaces,
  initialSearch = '',
  initialMarketplace = '',
  canEdit,
  showManualRegistration,
}: WarehouseCsWorkstationProps) {
  const router = useRouter()
  const scanInputRef = useRef<HTMLInputElement>(null)

  const [items, setItems] = useState<SerializableWarehouseClaimItem[]>(initialItems)
  const [activeKpi, setActiveKpi] = useState<KpiFilterKey>('pending_inspection')
  const [includeClosed, setIncludeClosed] = useState(false)
  const [claimTypeFilter, setClaimTypeFilter] = useState<'all' | 'return' | 'exchange'>('all')
  const [marketplaceFilter, setMarketplaceFilter] = useState(initialMarketplace)
  const [searchQuery, setSearchQuery] = useState(initialSearch)
  const [selectedKey, setSelectedKey] = useState<string | null>(initialItems[0]?.key ?? null)
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false)

  // Barcode scan state
  const [scanInput, setScanInput] = useState('')
  const [scanning, setScanning] = useState(false)
  const [scanFeedback, setScanFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [recentScans, setRecentScans] = useState<RecentScanChip[]>([])

  // 1-click warehouse inspection action box state
  const [showIssueForm, setShowIssueForm] = useState(false)
  const [selectedIssueTags, setSelectedIssueTags] = useState<string[]>([])
  const [warehouseMemo, setWarehouseMemo] = useState('')
  const [evidenceMediaInput, setEvidenceMediaInput] = useState('')
  const [submittingInspect, setSubmittingInspect] = useState(false)
  const [faultDisputeWarning, setFaultDisputeWarning] = useState<string | null>(null)
  const [inspectFeedback, setInspectFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  // Secondary CS tools state
  const [showManualModal, setShowManualModal] = useState(false)
  const [showAdvancedCs, setShowAdvancedCs] = useState(false)
  const [csMemoDraft, setCsMemoDraft] = useState('')
  const [csMemoSaving, setCsMemoSaving] = useState(false)
  const [csMemoNotice, setCsMemoNotice] = useState<string | null>(null)
  const [copiedText, setCopiedText] = useState<string | null>(null)
  const [orderModalTarget, setOrderModalTarget] = useState<{
    orderId: string | null
    fallback: CsOrderDetailFallback | null
  } | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const todayYmd = useMemo(() => getKstTodayYmd(), [])

  const isClosedItem = useCallback((item: SerializableWarehouseClaimItem) => {
    return (
      item.claimStatus === 'completed'
      || item.claimStatus === 'rejected'
      || item.claimStatus === 'withdrawn'
    )
  }, [])

  const isPendingInspection = useCallback((item: SerializableWarehouseClaimItem) => {
    const wh = item.linkedRecall?.warehouseInspectionStatus
    if (wh === 'normal_remorse' || wh === 'issue_flagged') return false
    if (item.inspection?.status === 'done') return false
    return !isClosedItem(item)
  }, [isClosedItem])

  const isIssueHold = useCallback((item: SerializableWarehouseClaimItem) => {
    if (
      item.linkedRecall?.warehouseInspectionStatus === 'issue_flagged'
      || item.linkedRecall?.siteProcessStatus === 'hold_issue'
    ) {
      return true
    }
    if (
      item.inspection?.status === 'done'
      && item.inspection.verdict !== 'good'
      && !isClosedItem(item)
    ) {
      return true
    }
    return false
  }, [isClosedItem])

  const isNormalRemorse = useCallback((item: SerializableWarehouseClaimItem) => {
    if (item.linkedRecall?.warehouseInspectionStatus === 'normal_remorse') return true
    if (item.inspection?.status === 'done' && item.inspection.verdict === 'good') return true
    return false
  }, [])

  const isInspectedToday = useCallback((item: SerializableWarehouseClaimItem) => {
    return (
      isIsoOnKstDate(item.linkedRecall?.warehouseInspectedAt, todayYmd)
      || isIsoOnKstDate(item.inspection?.inspectedAt, todayYmd)
    )
  }, [todayYmd])

  const isRestockPending = useCallback((item: SerializableWarehouseClaimItem) => {
    if (item.linkedRecall?.restockStatus === 'completed' || item.inspection?.inventoryReflectedAt) {
      return false
    }
    return (
      item.linkedRecall?.restockStatus === 'pending'
      || (isNormalRemorse(item) && !isIssueHold(item))
    )
  }, [isIssueHold, isNormalRemorse])

  const isRestockCompleted = useCallback((item: SerializableWarehouseClaimItem) => {
    return (
      item.linkedRecall?.restockStatus === 'completed'
      || Boolean(item.inspection?.inventoryReflectedAt)
    )
  }, [])

  // KPI metrics
  const kpiCounts = useMemo(() => {
    let pendingInspection = 0
    let inspectedToday = 0
    let normalRemorse = 0
    let issueHold = 0
    let restockPending = 0
    let restockCompleted = 0

    for (const item of items) {
      if (isPendingInspection(item)) pendingInspection += 1
      if (isInspectedToday(item)) inspectedToday += 1
      if (isNormalRemorse(item)) normalRemorse += 1
      if (isIssueHold(item)) issueHold += 1
      if (isRestockPending(item)) restockPending += 1
      if (isRestockCompleted(item)) restockCompleted += 1
    }

    return {
      pendingInspection,
      inspectedToday,
      normalRemorse,
      issueHold,
      restockPending,
      restockCompleted,
    }
  }, [
    items,
    isInspectedToday,
    isIssueHold,
    isNormalRemorse,
    isPendingInspection,
    isRestockCompleted,
    isRestockPending,
  ])

  // Filtered left list
  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return items.filter((item) => {
      if (!includeClosed && isClosedItem(item)) {
        if (activeKpi === 'pending_inspection') return false
      }

      if (!includeClosed) {
        if (activeKpi === 'pending_inspection' && !isPendingInspection(item)) return false
        if (activeKpi === 'inspected_today' && !isInspectedToday(item)) return false
        if (activeKpi === 'normal_remorse' && !isNormalRemorse(item)) return false
        if (activeKpi === 'issue_hold' && !isIssueHold(item)) return false
        if (activeKpi === 'restock' && !(isRestockPending(item) || isRestockCompleted(item))) {
          return false
        }
      } else {
        // When includeClosed is ON, still respect explicit issue/today/remorse/restock filters if selected
        if (activeKpi === 'inspected_today' && !isInspectedToday(item)) return false
        if (activeKpi === 'normal_remorse' && !isNormalRemorse(item)) return false
        if (activeKpi === 'issue_hold' && !isIssueHold(item)) return false
        if (activeKpi === 'restock' && !(isRestockPending(item) || isRestockCompleted(item))) {
          return false
        }
      }

      if (claimTypeFilter !== 'all' && item.claimType !== claimTypeFilter) return false
      if (marketplaceFilter && item.marketplaceId !== marketplaceFilter) return false

      if (!q) return true
      const haystack = [
        item.marketplaceName,
        item.marketplaceOrderId,
        item.sabangnetOrderId,
        item.marketplaceClaimId,
        item.productName,
        item.optionName,
        item.sku,
        item.warehouseLocation,
        item.originalTrackingNumber,
        item.returnTrackingNumber,
        item.reshipTrackingNumber,
        item.originalReason,
        item.processingMemo,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [
    items,
    includeClosed,
    activeKpi,
    claimTypeFilter,
    marketplaceFilter,
    searchQuery,
    isClosedItem,
    isPendingInspection,
    isInspectedToday,
    isNormalRemorse,
    isIssueHold,
    isRestockPending,
    isRestockCompleted,
  ])

  const selectedItem = useMemo(() => {
    if (selectedKey) {
      const exact = items.find((i) => i.key === selectedKey)
      if (exact) return exact
    }
    return filteredItems[0] ?? items[0] ?? null
  }, [selectedKey, items, filteredItems])

  // Sync form controls whenever selected item changes
  useEffect(() => {
    if (!selectedItem) return
    setShowIssueForm(selectedItem.linkedRecall?.warehouseInspectionStatus === 'issue_flagged')
    setSelectedIssueTags(selectedItem.linkedRecall?.warehouseIssueTags ?? [])
    setWarehouseMemo(selectedItem.linkedRecall?.warehouseMemo ?? '')
    setEvidenceMediaInput((selectedItem.linkedRecall?.warehouseMediaUrls ?? []).join('\n'))
    setFaultDisputeWarning(null)
    setInspectFeedback(null)
    setCsMemoDraft(selectedItem.processingMemo ?? '')
    setCsMemoNotice(null)
  }, [selectedItem])

  // Auto-focus barcode scanner on mount
  useEffect(() => {
    scanInputRef.current?.focus()
  }, [])

  const mergeUpdatedRecallIntoItems = useCallback((recall: OfficeRecallHubItem, targetKey?: string) => {
    const linked = recallToLinkedSummary(recall)
    setItems((prev) => {
      const idx = prev.findIndex(
        (it) =>
          (targetKey && it.key === targetKey)
          || (recall.linkedClaimId && it.claimId === recall.linkedClaimId)
          || it.recallId === recall.id
          || (recall.marketplaceOrderId && it.marketplaceOrderId === recall.marketplaceOrderId),
      )
      if (idx >= 0) {
        const cur = prev[idx]
        const nextMedia: ClaimMediaItem[] = [...cur.media]
        const seen = new Set(nextMedia.map((m) => m.url))
        for (const url of recall.warehouseMediaUrls ?? []) {
          if (!seen.has(url)) {
            seen.add(url)
            nextMedia.push({
              url,
              kind: /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url) ? 'video' : 'image',
              label: '물류 검수 증빙',
              source: 'warehouse',
            })
          }
        }
        const updatedItem: SerializableWarehouseClaimItem = {
          ...cur,
          recallId: recall.id,
          returnTrackingNumber: cur.returnTrackingNumber ?? recall.trackingNumber,
          warehouseLocation: cur.warehouseLocation ?? recall.warehouseLocation ?? null,
          availableStock: cur.availableStock ?? recall.items[0]?.availableStock ?? null,
          linkedRecall: linked,
          media: nextMedia,
          updatedAt: recall.updatedAt,
        }
        const copy = [...prev]
        copy[idx] = updatedItem
        return copy
      }
      const created = recallToWorkstationItem(recall)
      return [created, ...prev]
    })
  }, [])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const res = await fetch('/api/shipping/office-recalls?category=exchange_return&limit=200', {
        cache: 'no-store',
      })
      if (res.ok) {
        const json = (await res.json()) as { items?: OfficeRecallHubItem[] }
        if (Array.isArray(json.items)) {
          for (const rec of json.items) {
            mergeUpdatedRecallIntoItems(rec)
          }
        }
      }
      router.refresh()
    } finally {
      setRefreshing(false)
    }
  }, [mergeUpdatedRecallIntoItems, router])

  // Barcode scan submit
  const handleBarcodeScan = async (e: FormEvent) => {
    e.preventDefault()
    unlockScanAudio()
    const raw = scanInput.trim()
    if (!raw) {
      scanInputRef.current?.focus()
      return
    }
    const cleanNeedle = raw.replace(/[^0-9A-Za-z]/g, '').toLowerCase()

    // 1) Instant local match check (tracking number, order number, sabangnet order ID)
    const localMatch = items.find((item) => {
      const fields = [
        item.returnTrackingNumber,
        item.originalTrackingNumber,
        item.reshipTrackingNumber,
        item.marketplaceOrderId,
        item.sabangnetOrderId,
        item.marketplaceClaimId,
      ]
      return fields.some((val) => {
        if (!val) return false
        const norm = val.replace(/[^0-9A-Za-z]/g, '').toLowerCase()
        return norm === cleanNeedle || norm.includes(cleanNeedle)
      })
    })

    setScanning(true)
    setScanFeedback(null)
    try {
      const res = await fetch('/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackingNumber: raw,
          sourceMode: 'warehouse_return_scan',
          forcedCategory: 'exchange_return',
          claimId: localMatch?.claimId ?? undefined,
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        ttsText?: string
        item?: OfficeRecallHubItem
      }
      if (!res.ok || !json.ok || !json.item) {
        if (localMatch) {
          setSelectedKey(localMatch.key)
          setMobileDetailOpen(true)
          playSuccessChime()
          setScanFeedback({ tone: 'ok', text: `기존 클레임 매칭 완료 (${localMatch.marketplaceName})` })
          setScanInput('')
          return
        }
        setScanFeedback({ tone: 'error', text: json.error ?? '송장 스캔 처리에 실패했습니다.' })
        playErrorBuzzer()
        return
      }

      playSuccessChime()
      speakScanMessage(json.ttsText || '교환 반품 확인')
      const matchedTargetKey =
        localMatch?.key
        ?? (json.item.linkedClaimId ? `claim:${json.item.linkedClaimId}` : `recall:${json.item.id}`)
      mergeUpdatedRecallIntoItems(json.item, localMatch?.key)
      setSelectedKey(matchedTargetKey)
      setMobileDetailOpen(true)
      setRecentScans((prev) => {
        const chip: RecentScanChip = {
          key: matchedTargetKey,
          trackingNumber: json.item!.trackingNumber,
          label: json.item!.marketplaceName,
          scannedAt: new Date().toISOString(),
        }
        return [chip, ...prev.filter((c) => c.key !== chip.key)].slice(0, 6)
      })
      setScanFeedback({
        tone: 'ok',
        text: `스캔 매칭 완료: ${json.item.trackingNumber} (${json.item.marketplaceName}) — 우측 상세 패널에서 검수하세요.`,
      })
      setScanInput('')
    } catch {
      if (localMatch) {
        setSelectedKey(localMatch.key)
        setScanFeedback({ tone: 'ok', text: `기존 클레임 매칭 완료 (${localMatch.marketplaceName})` })
        setScanInput('')
      } else {
        setScanFeedback({ tone: 'error', text: '바코드 스캔 중 네트워크 오류가 발생했습니다.' })
        playErrorBuzzer()
      }
    } finally {
      setScanning(false)
      scanInputRef.current?.focus()
    }
  }

  // 1-Click 2-Branch Warehouse Physical Inspection
  const handleSubmitWarehouseInspection = async (
    result: 'normal_remorse' | 'issue_flagged',
    confirmFaultDisputeOverride = false,
  ) => {
    if (!selectedItem) return
    unlockScanAudio()
    setSubmittingInspect(true)
    setInspectFeedback(null)

    try {
      // Ensure a cancelled_waybill_recalls record exists and is linked to this claim!
      let recallId = selectedItem.recallId
      if (!recallId) {
        const syntheticTracking =
          selectedItem.returnTrackingNumber
          || selectedItem.originalTrackingNumber
          || selectedItem.marketplaceOrderId
          || selectedItem.marketplaceClaimId
          || `CLAIM-${selectedItem.claimId ?? selectedItem.key}`

        const linkRes = await fetch('/api/shipping/office-recalls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            trackingNumber: syntheticTracking,
            sourceMode: 'warehouse_return_scan',
            forcedCategory: 'exchange_return',
            claimId: selectedItem.claimId ?? undefined,
          }),
        })
        const linkJson = (await linkRes.json()) as {
          ok?: boolean
          error?: string
          item?: OfficeRecallHubItem
        }
        if (!linkRes.ok || !linkJson.ok || !linkJson.item) {
          setInspectFeedback({
            tone: 'error',
            text: linkJson.error ?? '검수 레코드 생성에 실패했습니다.',
          })
          return
        }
        recallId = linkJson.item.id
        mergeUpdatedRecallIntoItems(linkJson.item, selectedItem.key)
      }

      const mediaUrls = evidenceMediaInput
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean)

      const res = await fetch(`/api/shipping/office-recalls/${recallId}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inspectionResult: result,
          claimType: selectedItem.claimType,
          issueTags: result === 'issue_flagged' ? selectedIssueTags : [],
          warehouseMemo: warehouseMemo.trim() || undefined,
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
        setInspectFeedback({ tone: 'error', text: json.error ?? '검수 판정 저장에 실패했습니다.' })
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
      if (json.item) {
        mergeUpdatedRecallIntoItems(json.item, selectedItem.key)
      }
      if (result === 'normal_remorse') {
        playSuccessChime()
        speakScanMessage('단순변심 정상입고 완료')
        setInspectFeedback({
          tone: 'ok',
          text: '✅ 정상입고 완료 — 단순변심 자동처리 큐 및 오카 실시간 알림이 발송되었습니다.',
        })
      } else {
        playErrorBuzzer()
        speakScanMessage('문제건 보류 등록')
        setInspectFeedback({
          tone: 'ok',
          text: '⚠️ 문제건 보류 완료 — 쇼핑몰 자동승인이 보류되고 담당자 알람이 발송되었습니다.',
        })
      }
      scanInputRef.current?.focus()
    } catch {
      setInspectFeedback({ tone: 'error', text: '검수 저장 중 네트워크 오류가 발생했습니다.' })
    } finally {
      setSubmittingInspect(false)
    }
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedText(text)
      setTimeout(() => setCopiedText(null), 1500)
    } catch {
      // Clipboard may be unavailable in test environments
    }
  }

  const handleSaveCsMemo = async () => {
    if (!selectedItem?.claimId) return
    setCsMemoSaving(true)
    setCsMemoNotice(null)
    try {
      const res = await updateClaimMemo(selectedItem.claimId, csMemoDraft.trim())
      if (res.success) {
        setCsMemoNotice('CS 메모가 저장되었습니다.')
        setItems((prev) =>
          prev.map((it) =>
            it.key === selectedItem.key ? { ...it, processingMemo: csMemoDraft.trim() || null } : it,
          ),
        )
      } else {
        setCsMemoNotice(res.error ?? 'CS 메모 저장 실패')
      }
    } finally {
      setCsMemoSaving(false)
    }
  }

  const toggleIssueTag = (code: string) => {
    setSelectedIssueTags((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    )
  }

  // Selected item derived view helpers
  const selectedFault = selectedItem
    ? classifyClaimFaultAndFee({
        reason: selectedItem.originalReason ?? selectedItem.reason,
        faultType: selectedItem.faultType,
        reasonCategory: selectedItem.reasonCategory,
        warehouseInspectionStatus: selectedItem.linkedRecall?.warehouseInspectionStatus,
        warehouseIssueTags: selectedItem.linkedRecall?.warehouseIssueTags,
        inspection: selectedItem.inspection,
      })
    : null

  const selectedPipeline = selectedItem
    ? deriveTripleStagesAndPipeline({
        claimType: selectedItem.claimType,
        claimStatus: selectedItem.claimStatus,
        requestedAt: selectedItem.requestedAt,
        inspection: selectedItem.inspection,
        workflow: selectedItem.workflow,
        recall: selectedItem.linkedRecall,
      })
    : null

  const kpiCards: Array<{
    key: KpiFilterKey
    label: string
    value: string
    subtext: string
    toneClass: string
    activeRing: string
  }> = [
    {
      key: 'pending_inspection',
      label: '물류 입고·검수 대기',
      value: `${kpiCounts.pendingInspection.toLocaleString('ko-KR')}건`,
      subtext: '기본 집중 대기열',
      toneClass: 'text-sky-700',
      activeRing: 'border-sky-600 bg-sky-50/90 ring-2 ring-sky-200',
    },
    {
      key: 'inspected_today',
      label: '오늘 검수 완료',
      value: `${kpiCounts.inspectedToday.toLocaleString('ko-KR')}건`,
      subtext: `KST ${todayYmd}`,
      toneClass: 'text-emerald-700',
      activeRing: 'border-emerald-600 bg-emerald-50/90 ring-2 ring-emerald-200',
    },
    {
      key: 'normal_remorse',
      label: '단순변심 자동처리',
      value: `${kpiCounts.normalRemorse.toLocaleString('ko-KR')}건`,
      subtext: '진행 / 완료',
      toneClass: 'text-indigo-700',
      activeRing: 'border-indigo-600 bg-indigo-50/90 ring-2 ring-indigo-200',
    },
    {
      key: 'issue_hold',
      label: '문제·특이건 보류',
      value: `${kpiCounts.issueHold.toLocaleString('ko-KR')}건`,
      subtext: kpiCounts.issueHold > 0 ? '🚨 담당자 확인 필요' : '보류건 없음',
      toneClass: kpiCounts.issueHold > 0 ? 'text-red-700' : 'text-slate-600',
      activeRing:
        kpiCounts.issueHold > 0
          ? 'border-red-600 bg-red-50 ring-2 ring-red-200'
          : 'border-slate-700 bg-slate-50 ring-2 ring-slate-200',
    },
    {
      key: 'restock',
      label: '양품 재고반영',
      value: `${kpiCounts.restockPending} / ${kpiCounts.restockCompleted}`,
      subtext: '대기 / 완료',
      toneClass: 'text-teal-700',
      activeRing: 'border-teal-600 bg-teal-50/90 ring-2 ring-teal-200',
    },
  ]

  return (
    <div className="min-w-0 space-y-3 overflow-x-hidden pb-8">
      {/* Compact Workstation Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
            상품검수 · CS 워크스테이션
          </h1>
          {kpiCounts.issueHold > 0 && (
            <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-extrabold text-white tabular-nums">
              보류 {kpiCounts.issueHold}건
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Link
            href="/mobile/inspection"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <Smartphone className="h-3.5 w-3.5 text-slate-500" />
            모바일 검수
          </Link>
          {showManualRegistration && (
            <button
              type="button"
              onClick={() => setShowManualModal((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-bold text-sky-800 hover:bg-sky-100"
            >
              <Plus className="h-3.5 w-3.5" />
              수기 CS 등록
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            새로고침
          </button>
        </div>
      </div>

      {/* Collapsible Manual CS Registration */}
      {showManualRegistration && showManualModal && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3">
          <ManualRegistration source="claim" compact />
        </div>
      )}

      {/* 2. Top Urgent Problem Alert Banner (Traffic-light style) */}
      {kpiCounts.issueHold > 0 && (
        <div
          role="alert"
          data-testid="cs-problem-alert-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-red-400 bg-gradient-to-r from-red-600 via-rose-600 to-amber-600 px-4 py-2.5 text-white shadow-sm"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <div className="text-sm font-extrabold">
              🚨 문제·특이건 확인 필요: 자동승인 보류 {kpiCounts.issueHold}건
              <span className="ml-2 hidden text-xs font-semibold text-amber-100 sm:inline">
                파손·사용흔적·귀책분쟁 등으로 자동처리가 중단된 건입니다.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveKpi('issue_hold')}
            className="rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-red-700 shadow-xs hover:bg-red-50"
          >
            문제·보류건 즉시 필터 ({kpiCounts.issueHold}) →
          </button>
        </div>
      )}

      {/* 3. 5 Clickable KPI Status Cards + [전체/과거 종결 포함 보기] toggle */}
      <section aria-label="물류 검수 현황 KPI" data-testid="cs-kpi-band" className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {kpiCards.map((card) => {
            const active = activeKpi === card.key
            const highlightIssue = card.key === 'issue_hold' && kpiCounts.issueHold > 0
            return (
              <button
                key={card.key}
                type="button"
                aria-pressed={active}
                data-testid={`cs-kpi-${card.key}`}
                onClick={() => setActiveKpi(card.key)}
                className={`flex flex-col justify-between rounded-xl border p-3 text-left transition-all ${
                  active
                    ? card.activeRing
                    : highlightIssue
                      ? 'border-red-300 bg-red-50/70 hover:border-red-400 hover:bg-red-50'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                }`}
              >
                <span className="text-[11px] font-bold text-slate-600">{card.label}</span>
                <div className={`mt-1 text-xl font-extrabold tabular-nums ${card.toneClass}`}>
                  {card.value}
                </div>
                <span className="mt-0.5 text-[10px] font-medium text-slate-500">
                  {card.subtext}
                </span>
              </button>
            )
          })}
        </div>

        {/* 4. Integrated Slim Barcode Scan Workbar + Quick Filters */}
        <div className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-xs space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={handleBarcodeScan} className="flex min-w-[280px] flex-1 items-center gap-2">
              <div className="relative flex-1">
                <Barcode className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-sky-600" />
                <input
                  ref={scanInputRef}
                  type="text"
                  autoFocus
                  data-testid="cs-barcode-scan-input"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="반송장 · 원송장 · 주문번호 바코드 스캔 — Enter 즉시 매칭"
                  className="h-9 w-full rounded-lg border-2 border-sky-300 bg-sky-50/30 pr-3 pl-9 font-mono text-sm font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={scanning}
                className="h-9 shrink-0 rounded-lg bg-sky-700 px-3.5 text-xs font-extrabold text-white shadow-xs hover:bg-sky-800 disabled:opacity-50"
              >
                {scanning ? '매칭 중...' : '스캔 매칭'}
              </button>
            </form>

            {/* Quick Type Toggle */}
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-bold">
              {(
                [
                  { value: 'all', label: '전체' },
                  { value: 'return', label: '반품' },
                  { value: 'exchange', label: '교환' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setClaimTypeFilter(opt.value)}
                  className={`rounded-md px-2.5 py-1 transition ${
                    claimTypeFilter === opt.value
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Marketplace filter */}
            <select
              aria-label="쇼핑몰 필터"
              value={marketplaceFilter}
              onChange={(e) => setMarketplaceFilter(e.target.value)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700"
            >
              <option value="">전체 쇼핑몰</option>
              {marketplaces.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>

            {/* Keyword search */}
            <div className="relative w-48 sm:w-56">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                aria-label="목록 검색"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="상품명·SKU·주문번호 검색"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white pr-2.5 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
              />
            </div>

            {/* Closed History Toggle */}
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100">
              <input
                type="checkbox"
                checked={includeClosed}
                onChange={(e) => setIncludeClosed(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600"
              />
              <span>전체/과거 종결 포함 보기</span>
            </label>
          </div>

          {/* Scan Feedback & Recent Scan History Chips */}
          {(scanFeedback || recentScans.length > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
              {scanFeedback ? (
                <div
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                    scanFeedback.tone === 'ok'
                      ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                      : 'bg-red-50 text-red-700 ring-1 ring-red-200'
                  }`}
                >
                  {scanFeedback.text}
                </div>
              ) : (
                <span />
              )}

              {recentScans.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-500">
                    <History className="h-3 w-3" />
                    최근 스캔:
                  </span>
                  {recentScans.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      onClick={() => {
                        setSelectedKey(chip.key)
                        setMobileDetailOpen(true)
                      }}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-bold transition ${
                        selectedItem?.key === chip.key
                          ? 'border-sky-600 bg-sky-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-sky-50'
                      }`}
                    >
                      <span>{chip.trackingNumber}</span>
                      <span className="font-sans font-normal opacity-80">({chip.label})</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 5. Main 2-Column Split Workstation (Left Compact 4 cols + Right Wide Detail 8 cols) */}
      <div
        data-testid="cs-split-workstation"
        className="grid grid-cols-1 gap-3 lg:grid-cols-12"
      >
        {/* LEFT PANE: Compact Inspection Queue Cards */}
        <aside
          aria-label="물류 검수 대기 리스트"
          className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs lg:col-span-4 lg:h-[calc(100vh-19.5rem)] lg:min-h-[560px]"
        >
          <div className="flex shrink-0 items-center justify-between border-b bg-slate-50/90 px-3 py-2 text-xs">
            <span className="font-extrabold text-slate-800">
              검수 목록 ({filteredItems.length.toLocaleString('ko-KR')}건)
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              클릭하여 우측 상세 열기
            </span>
          </div>

          <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-14 text-center text-xs text-slate-400">
                <PackageCheck className="mb-2 h-8 w-8 text-slate-300" />
                <p className="font-semibold text-slate-500">조건에 해당하는 검수 건이 없습니다.</p>
                <p className="mt-1 text-[11px]">
                  송장 바코드를 스캔하거나 상단 KPI 탭을 전환해 보세요.
                </p>
              </div>
            ) : (
              filteredItems.map((item) => {
                const isSelected = selectedItem?.key === item.key
                const elapsedDays = computeElapsedDays(item.requestedAt)
                const fault = classifyClaimFaultAndFee({
                  reason: item.originalReason ?? item.reason,
                  faultType: item.faultType,
                  reasonCategory: item.reasonCategory,
                  warehouseInspectionStatus: item.linkedRecall?.warehouseInspectionStatus,
                  warehouseIssueTags: item.linkedRecall?.warehouseIssueTags,
                  inspection: item.inspection,
                })
                const stages = deriveTripleStagesAndPipeline({
                  claimType: item.claimType,
                  claimStatus: item.claimStatus,
                  requestedAt: item.requestedAt,
                  inspection: item.inspection,
                  workflow: item.workflow,
                  recall: item.linkedRecall,
                })
                const trackingDisplay = item.returnTrackingNumber || item.originalTrackingNumber

                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`cs-queue-card-${item.key}`}
                    onClick={() => {
                      setSelectedKey(item.key)
                      setMobileDetailOpen(true)
                    }}
                    className={`block w-full border-l-4 px-3 py-2.5 text-left transition ${
                      isSelected
                        ? 'border-l-sky-600 bg-sky-50/80'
                        : stages.logisticsStage === 'issue'
                          ? 'border-l-red-500 bg-red-50/35 hover:bg-red-50/60'
                          : 'border-l-transparent bg-white hover:bg-slate-50'
                    }`}
                  >
                    {/* Line 1: Type + Marketplace + Elapsed D+N */}
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                            item.claimType === 'exchange'
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {item.claimType === 'exchange' ? '교환' : '반품'}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                          {item.marketplaceName}
                        </span>
                        {item.warehouseLocation && (
                          <span className="rounded bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-800 ring-1 ring-teal-200">
                            {item.warehouseLocation}
                          </span>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                          elapsedDays >= 3 && stages.logisticsStage === 'pending'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        D+{elapsedDays}
                      </span>
                    </div>

                    {/* Line 2: Product + Option + Qty */}
                    <div
                      data-no-translate
                      className="mt-1.5 line-clamp-1 text-xs font-bold text-slate-900"
                    >
                      {item.productName || '(상품명 미기재)'}
                      <span className="ml-1 font-mono text-[11px] font-extrabold text-sky-700">
                        ×{item.quantity}
                      </span>
                    </div>
                    {item.optionName && (
                      <div className="line-clamp-1 text-[11px] text-slate-500">
                        {item.optionName}
                      </div>
                    )}

                    {/* Line 3: Reason fault pill + tracking */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.2 text-[10px] font-bold ${
                          fault.customerClaimsSellerFault
                            ? 'bg-red-100 text-red-800'
                            : 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                        }`}
                      >
                        {fault.customerClaimsSellerFault ? '불량·파손 주장' : '단순변심'}
                      </span>
                      {trackingDisplay && (
                        <span className="font-mono text-[10px] text-slate-500">
                          {trackingDisplay}
                        </span>
                      )}
                      {item.media.length > 0 && (
                        <span className="rounded bg-indigo-50 px-1.5 py-0.2 text-[10px] font-bold text-indigo-700">
                          📷 {item.media.length}
                        </span>
                      )}
                    </div>

                    {/* Line 4: Compact Triple Status Badges */}
                    <div className="mt-1.5">
                      <TripleStageBadges
                        logistics={stages.logisticsStage}
                        mall={stages.mallStage}
                        sabangnet={stages.sabangnetStage}
                        compact
                      />
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </aside>

        {/* RIGHT PANE: Wide Physical Inspection Detail Workspace (Fullscreen Sheet on < lg) */}
        <main
          aria-label="물류 검수 상세 워크스페이스"
          data-testid="cs-detail-workspace"
          className={`flex-col gap-3 lg:col-span-8 lg:flex ${
            mobileDetailOpen && selectedItem
              ? 'fixed inset-0 z-50 flex overflow-y-auto bg-slate-50 p-3 pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:static lg:z-auto lg:bg-transparent lg:p-0'
              : 'hidden'
          }`}
        >
          {selectedItem && (
            <div className="sticky top-0 z-20 -mx-3 -mt-3 flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur lg:hidden">
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 active:bg-slate-200"
              >
                ← 목록으로
              </button>
              <span className="min-w-0 truncate text-xs font-bold text-slate-700">
                {selectedItem.marketplaceName} · {selectedItem.claimType === 'exchange' ? '교환' : '반품'}
              </span>
              <span className="w-12" />
            </div>
          )}
          {!selectedItem || !selectedFault || !selectedPipeline ? (
            <div className="flex min-h-[420px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
              <Barcode className="mb-3 h-10 w-10 text-slate-300" />
              <h2 className="text-sm font-extrabold text-slate-700">
                검수할 반품·교환 건을 선택하거나 송장 바코드를 스캔하세요
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                상단 바코드 입력창에 반송장·원송장·주문번호를 스캔하면 즉시 이 화면에 상세 정보와 창고 위치가 열립니다.
              </p>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
              {/* ① Core Summary Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-md px-2 py-0.5 text-xs font-extrabold ${
                        selectedItem.claimType === 'exchange'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-amber-500 text-white'
                      }`}
                    >
                      {selectedItem.claimType === 'exchange' ? '교환 검수' : '반품 검수'}
                    </span>
                    <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800">
                      {selectedItem.marketplaceName}
                    </span>
                    {!selectedItem.orderId && (
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                        원주문 미연동
                      </span>
                    )}
                    <span className="text-xs font-medium text-slate-500">
                      접수 {formatKstShort(selectedItem.requestedAt)} (D+{computeElapsedDays(selectedItem.requestedAt)})
                    </span>
                  </div>

                  {/* Copyable Order / Sabangnet / Tracking Identifiers */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {selectedItem.marketplaceOrderId && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(selectedItem.marketplaceOrderId!)}
                        title="주문번호 복사"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono font-bold text-slate-800 hover:bg-slate-100"
                      >
                        <span className="font-sans text-[11px] font-medium text-slate-500">주문번호</span>
                        <span>{selectedItem.marketplaceOrderId}</span>
                        {copiedText === selectedItem.marketplaceOrderId ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3 text-slate-400" />
                        )}
                      </button>
                    )}

                    {selectedItem.sabangnetOrderId && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(selectedItem.sabangnetOrderId!)}
                        title="사방넷 주문번호 복사"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <span className="font-sans text-[11px] font-medium text-slate-500">사방넷</span>
                        <span>{selectedItem.sabangnetOrderId}</span>
                        {copiedText === selectedItem.sabangnetOrderId ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3 text-slate-400" />
                        )}
                      </button>
                    )}

                    {selectedItem.originalTrackingNumber && (
                      <a
                        href={
                          buildCarrierTrackingUrl(
                            selectedItem.originalTrackingNumber,
                            selectedItem.originalCarrier,
                          ) ?? '#'
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-800 hover:bg-sky-100"
                      >
                        <Truck className="h-3 w-3" />
                        <span>원송장 {selectedItem.originalTrackingNumber}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}

                    {selectedItem.returnTrackingNumber && (
                      <a
                        href={buildCarrierTrackingUrl(selectedItem.returnTrackingNumber) ?? '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                      >
                        <Truck className="h-3 w-3" />
                        <span>회수송장 {selectedItem.returnTrackingNumber}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedItem.sourceUrl && (
                    <a
                      href={selectedItem.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100"
                    >
                      파트너센터 열기
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setOrderModalTarget({
                        orderId: selectedItem.orderId,
                        fallback: {
                          marketplaceName: selectedItem.marketplaceName,
                          marketplaceOrderId: selectedItem.marketplaceOrderId,
                          marketplaceReferenceId: selectedItem.marketplaceClaimId,
                          productName: selectedItem.productName,
                          optionName: selectedItem.optionName,
                          buyerName: maskCustomerName(selectedItem.buyerName),
                          recipientName: maskCustomerName(selectedItem.recipientName),
                          requestedAt: selectedItem.requestedAt,
                          description: selectedItem.originalReason,
                          processingMemo: selectedItem.processingMemo,
                          trackingNumber: selectedItem.originalTrackingNumber,
                          carrierName: selectedItem.originalCarrier,
                        },
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    원주문 상세
                  </button>
                </div>
              </div>

              {/* ② Product & Warehouse Location · Live Stock Card (Essential for Warehouse Floor!) */}
              <div
                data-testid="cs-warehouse-location-stock-card"
                className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-gradient-to-r from-slate-50 via-white to-teal-50/40 p-3.5 md:grid-cols-12"
              >
                <div className="space-y-1 md:col-span-6">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500">
                    <Package className="h-3.5 w-3.5 text-slate-400" />
                    <span>회수 상품 · SKU · 수량</span>
                  </div>
                  <div data-no-translate className="text-sm font-extrabold text-slate-900">
                    {selectedItem.productName || '(상품명 미기재)'}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {selectedItem.optionName && (
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                        옵션: {selectedItem.optionName}
                      </span>
                    )}
                    {selectedItem.sku && (
                      <span className="rounded bg-white px-2 py-0.5 font-mono font-bold text-slate-800 ring-1 ring-slate-200">
                        SKU: {selectedItem.sku}
                      </span>
                    )}
                    <span className="rounded bg-sky-100 px-2 py-0.5 font-mono font-extrabold text-sky-900">
                      수량 ×{selectedItem.quantity}
                    </span>
                  </div>
                </div>

                {/* Large Warehouse Location Badge */}
                <div className="flex flex-col justify-center rounded-lg border border-teal-200 bg-teal-50/80 px-3.5 py-2.5 md:col-span-3">
                  <span className="flex items-center gap-1 text-[10px] font-bold text-teal-800">
                    <MapPin className="h-3 w-3" />
                    창고 적치 로케이션
                  </span>
                  <div
                    data-testid="cs-warehouse-location-badge"
                    className="mt-0.5 font-mono text-lg font-extrabold tracking-tight text-teal-950"
                  >
                    {selectedItem.warehouseLocation || '위치 미지정'}
                  </div>
                </div>

                {/* Live Available Stock Badge */}
                <div
                  className={`flex flex-col justify-center rounded-lg border px-3.5 py-2.5 md:col-span-3 ${
                    selectedItem.availableStock === null
                      ? 'border-slate-200 bg-slate-50'
                      : selectedItem.availableStock > 0
                        ? 'border-emerald-200 bg-emerald-50/80'
                        : 'border-rose-200 bg-rose-50/80'
                  }`}
                >
                  <span className="flex items-center gap-1 text-[10px] font-bold text-slate-600">
                    <Box className="h-3 w-3" />
                    현재 창고 가용재고
                  </span>
                  <div
                    data-testid="cs-warehouse-stock-badge"
                    className={`mt-0.5 text-lg font-extrabold tabular-nums ${
                      selectedItem.availableStock === null
                        ? 'text-slate-500'
                        : selectedItem.availableStock > 0
                          ? 'text-emerald-800'
                          : 'text-rose-700'
                    }`}
                  >
                    {selectedItem.availableStock !== null
                      ? `${selectedItem.availableStock.toLocaleString('ko-KR')}개`
                      : '재고 미연동'}
                  </div>
                </div>
              </div>

              {/* ③ Customer Claim Verbatim Reason + Inline Photo/Video Viewer */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 md:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-700">고객 클레임 원문 & 귀책 판별</span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                        selectedFault.customerClaimsSellerFault
                          ? 'border border-red-300 bg-red-100 text-red-800'
                          : 'border border-emerald-300 bg-emerald-100 text-emerald-900'
                      }`}
                    >
                      {selectedFault.reasonBadgeLabel}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-white p-2.5 text-xs leading-relaxed text-slate-800">
                    {selectedItem.originalReason || selectedItem.reason || '등록된 고객 상세 사유가 없습니다.'}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span>배송비 안내: <strong>{selectedFault.shippingFeeNote}</strong></span>
                    {selectedItem.buyerName && (
                      <span>고객: {maskCustomerName(selectedItem.buyerName)}</span>
                    )}
                  </div>
                  {selectedItem.processingMemo && (
                    <div className="rounded-md border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-xs text-amber-950">
                      <span className="font-bold">기존 CS 메모:</span> {selectedItem.processingMemo}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 md:col-span-5">
                  <ClaimMediaViewer
                    media={selectedItem.media}
                    title="고객 · 물류 첨부 사진/영상"
                    emptyText="연결된 고객/물류 첨부 사진·영상이 없습니다."
                    compact
                  />
                </div>
              </div>

              {/* ④ One-Click 2-Branch Warehouse Inspection Action Box */}
              <section
                aria-label="원클릭 물류 실물 검수 판정"
                data-testid="cs-inspection-action-box"
                className="space-y-3 rounded-xl border-2 border-sky-200 bg-sky-50/30 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">
                      원클릭 물류 실물 검수 판정
                    </h3>
                    <p className="text-[11px] text-slate-600">
                      판정 즉시 상태가 반영되고 오카 실시간 알림(claim.warehouse_inspected)이 발송됩니다.
                    </p>
                  </div>
                  <TripleStageBadges
                    logistics={selectedPipeline.logisticsStage}
                    mall={selectedPipeline.mallStage}
                    sabangnet={selectedPipeline.sabangnetStage}
                  />
                </div>

                {/* Fault Dispute Safety Warning Guard */}
                {faultDisputeWarning && (
                  <div
                    role="alert"
                    data-testid="fault-dispute-warning"
                    className="rounded-xl border-2 border-amber-400 bg-amber-50 p-3 text-xs text-amber-950"
                  >
                    <div className="flex items-center gap-2 text-sm font-extrabold text-amber-900">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                      <span>{faultDisputeWarning}</span>
                    </div>
                    <p className="mt-1 text-amber-800">
                      고객이 불량·파손·오배송으로 접수한 건을 정상입고로 바로 자동처리하면 반품배송비 부담 분쟁이 발생할 수 있습니다.
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={submittingInspect}
                        onClick={() => {
                          setFaultDisputeWarning(null)
                          setShowIssueForm(true)
                          setSelectedIssueTags((prev) =>
                            prev.includes('fault_dispute') ? prev : [...prev, 'fault_dispute'],
                          )
                        }}
                        className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-red-700"
                      >
                        ⚠️ 귀책확인 문제건으로 전환
                      </button>
                      <button
                        type="button"
                        disabled={submittingInspect}
                        onClick={() => void handleSubmitWarehouseInspection('normal_remorse', true)}
                        className="rounded-lg border border-emerald-600 bg-white px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
                      >
                        단순변심 정상 확정
                      </button>
                    </div>
                  </div>
                )}

                {/* 2 Primary Decision Buttons */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={submittingInspect || !canEdit}
                    onClick={() => void handleSubmitWarehouseInspection('normal_remorse', false)}
                    className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>✅ 실물 이상없음 · 정상입고 완료 (단순변심 자동처리)</span>
                  </button>
                  <button
                    type="button"
                    disabled={submittingInspect || !canEdit}
                    onClick={() => setShowIssueForm((v) => !v)}
                    className="flex items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-red-600 disabled:opacity-50"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>⚠️ 문제있음 · 자동승인 보류</span>
                  </button>
                </div>

                {/* Branch B: Issue Tag Chips + Memo + Evidence Media URL */}
                {showIssueForm && (
                  <div
                    data-testid="cs-issue-hold-form"
                    className="space-y-2.5 rounded-xl border-2 border-red-200 bg-red-50/80 p-3"
                  >
                    <div className="text-xs font-extrabold text-red-900">
                      문제 사유 선택 (복수 선택 가능)
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {ISSUE_TAG_CHIPS.map((tag) => {
                        const active = selectedIssueTags.includes(tag.code)
                        return (
                          <button
                            key={tag.code}
                            type="button"
                            onClick={() => toggleIssueTag(tag.code)}
                            className={`rounded-full border px-3 py-1 text-xs font-bold transition ${
                              active
                                ? 'border-red-700 bg-red-600 text-white shadow-xs'
                                : 'border-red-200 bg-white text-red-900 hover:bg-red-100'
                            }`}
                          >
                            {tag.label}
                          </button>
                        )
                      })}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        aria-label="현장 검수 메모"
                        value={warehouseMemo}
                        onChange={(e) => setWarehouseMemo(e.target.value)}
                        placeholder="현장 검수 메모 (예: 모서리 파손·구성품 누락 확인)"
                        className="rounded-lg border border-red-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-red-500 focus:outline-none"
                      />
                      <input
                        type="text"
                        aria-label="증빙 사진 URL"
                        value={evidenceMediaInput}
                        onChange={(e) => setEvidenceMediaInput(e.target.value)}
                        placeholder="증빙 사진 URL (선택, 쉼표 구분)"
                        className="rounded-lg border border-red-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-red-500 focus:outline-none"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={submittingInspect || !canEdit}
                        onClick={() => void handleSubmitWarehouseInspection('issue_flagged', false)}
                        className="rounded-lg bg-red-700 px-4 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-red-800 disabled:opacity-50"
                      >
                        {submittingInspect ? '보류 처리 중...' : '⚠️ 문제건 보류 확정 (자동승인 중단 · 알람 발송)'}
                      </button>
                    </div>
                  </div>
                )}

                {inspectFeedback && (
                  <div
                    role="status"
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                      inspectFeedback.tone === 'ok'
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        : 'border-red-300 bg-red-50 text-red-700'
                    }`}
                  >
                    {inspectFeedback.text}
                  </div>
                )}
              </section>

              {/* ⑤ Bottom 5-Step Pipeline Visual Stepper Bar */}
              <ClaimPipelineStepper steps={selectedPipeline.steps} />

              {/* Secondary CS Actions (Memo / Structured Inventory Restock / Direct Reship / Workflow) */}
              {selectedItem.claimId && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedCs((v) => !v)}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100/70"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Box className="h-3.5 w-3.5 text-slate-500" />
                      상세 재고입고·직접재발송 차감 · CS 메모 · 담당자 워크플로
                    </span>
                    {showAdvancedCs ? (
                      <ChevronUp className="h-4 w-4 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-slate-500" />
                    )}
                  </button>

                  {showAdvancedCs && (
                    <div className="space-y-3 border-t border-slate-200 bg-white p-3.5">
                      {/* Quick CS Memo */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label htmlFor="cs-workstation-memo" className="text-xs font-bold text-slate-700">
                            CS 처리 메모
                          </label>
                          {csMemoNotice && (
                            <span className="text-[11px] font-semibold text-emerald-700">
                              {csMemoNotice}
                            </span>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <input
                            id="cs-workstation-memo"
                            type="text"
                            value={csMemoDraft}
                            onChange={(e) => setCsMemoDraft(e.target.value)}
                            placeholder="수거 예약번호, 반품비 확인, 담당자 메모 입력..."
                            className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            disabled={csMemoSaving || !canEdit}
                            onClick={() => void handleSaveCsMemo()}
                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                          >
                            {csMemoSaving ? '저장 중' : '메모 저장'}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                        <ClaimInspectionPanel
                          key={selectedItem.claimId}
                          claimId={selectedItem.claimId}
                          claimType={selectedItem.claimType}
                          claimStatus={selectedItem.claimStatus}
                          orderId={selectedItem.orderId}
                          initialInspection={selectedItem.inspection}
                          onInspectionSaved={(res) => {
                            setItems((prev) =>
                              prev.map((it) =>
                                it.claimId === selectedItem.claimId
                                  ? {
                                      ...it,
                                      claimStatus: res.claimStatus,
                                      inspection: res.inspection,
                                    }
                                  : it,
                              ),
                            )
                          }}
                          onStatusChanged={(nextStatus) => {
                            setItems((prev) =>
                              prev.map((it) =>
                                it.claimId === selectedItem.claimId
                                  ? { ...it, claimStatus: nextStatus }
                                  : it,
                              ),
                            )
                          }}
                        />
                        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                          <div className="mb-2 text-xs font-bold text-slate-700">
                            물류 / 담당자 / 몰 처리 상태 기록
                          </div>
                          <ClaimWorkflowEditor
                            id={selectedItem.claimId}
                            workflow={selectedItem.workflow}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </main>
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
