'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Barcode,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clipboard,
  ExternalLink,
  Images,
  MessageSquareReply,
  PackageCheck,
  PackageSearch,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ClaimInspectionPanel } from '@/components/cs/claim-inspection-panel'
import {
  CsOrderDetailModal,
  type CsOrderDetailFallback,
} from '@/components/cs/cs-order-detail-modal'
import { InquiryDraft, type InquiryDetailData } from '@/components/cs/inquiry-draft'
import { InquiryAttachmentGallery } from '@/components/cs/inquiry-attachment-gallery'
import { InquiryMarketplaceSummary } from '@/components/cs/inquiry-marketplace-summary'
import {
  extractInquiryAttachments,
  type InquiryMediaAttachment,
} from '@/lib/cs/inquiry-attachments'
import {
  formatInquirySourceDomain,
  resolveInquirySourceUrl,
} from '@/lib/cs/inquiry-source-url'
import {
  CLAIM_INSPECTION_FAULT_LABELS,
  CLAIM_INSPECTION_VERDICT_LABELS,
  type ClaimInspectionRecord,
} from '@/lib/cs/claim-inspection'
import {
  ACTIVE_INQUIRY_STATUS_FILTER_OPTIONS,
  DEFAULT_INQUIRY_PAGE_SIZE,
  INQUIRY_PAGE_SIZE_OPTIONS,
  INQUIRY_STATUS_FILTER_OPTIONS,
  isCompletedInquiryFilter,
  type InquiryReplyState,
  type InquiryReplyStatusFilterValue,
} from '@/lib/cs/inquiry-reply'
import type { InquiryMarketplaceSummary as InquiryMarketplaceSummaryData } from '@/lib/cs/inquiry-workbench-queries'
import { isSafeInquirySourceUrl } from '@/lib/cs/kakaobiz'
import type { CsTicketStats, CsTicketSource, CsWorkstream } from '@/lib/cs/queries'
import { CLAIM_STATUS_LABELS } from '@/lib/orders/claim-status'
import type { ClaimStatus } from '@/lib/orders/types'

export interface SerializableCsTicket {
  id: string
  source: CsTicketSource
  workstream: CsWorkstream
  title: string
  description: string | null
  answerText: string | null
  answeredAt: string | null
  status: string
  statusLabel: string
  type: string
  typeLabel: string
  marketplaceId: string
  marketplaceName: string
  marketplaceReferenceId: string
  orderId: string | null
  internalNo: string | null
  marketplaceOrderId: string | null
  buyerName: string | null
  recipientName: string | null
  productName: string | null
  requestedAt: string
  updatedAt: string
  needsLogistics: boolean
  needsMarketplaceReply: boolean
  needsHumanReview?: boolean
  reviewReason?: string | null
  draftAuthorType?: 'manual' | 'bot' | 'external' | null
  channelName?: string | null
  sourceUrl?: string | null
  optionName?: string | null
  processingMemo?: string | null
  images?: string[]
  attachments?: InquiryMediaAttachment[]
  hasMedia?: boolean
  hasVideo?: boolean
  lastMediaReceivedAt?: string | null
  mediaShareRequestedAt?: string | null
  inspection?: ClaimInspectionRecord | null
}

interface CsWorkbenchProps {
  tickets: SerializableCsTicket[]
  stats: CsTicketStats
  total: number
  marketplaces: Array<{ value: string; label: string }>
  page: number
  pageSize: number
  basePath?: string
  fixedSource?: CsTicketSource
  title?: string
  showBarcodeLookup?: boolean
  showInspectionTools?: boolean
  initialSelectedId?: string | null
  initialInquiryDraft?: { inquiryId: string; data: InquiryDetailData } | null
  inquirySummary?: InquiryMarketplaceSummaryData
  replyStatus?: InquiryReplyStatusFilterValue
  filters: {
    source: string
    workstream: string
    marketplace: string
    status: string
    search: string
    hasMedia?: boolean
    sort?: string
  }
}

interface BarcodeLookupOrder {
  orderId: string
  internalNo: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  status: string
  buyerName: string
  recipientName: string
  recipientPhone: string | null
  trackingNumber: string
  carrierName: string
  shippedAt: string | null
  deliveryMessage: string | null
  items: Array<{
    id: string
    productName: string
    optionText: string | null
    quantity: number
    sku: string | null
    lockedProductName: string | null
    lockedOptionName: string | null
    lockedQuantity: number | null
  }>
}

const SOURCE_OPTIONS = [
  { value: 'all', label: '전체' },
  { value: 'claim', label: '검수 요청' },
  { value: 'inquiry', label: '문의' },
]

const WORKSTREAM_OPTIONS = [
  { value: 'all', label: '전체' },
  { value: 'logistics', label: '검수 대기' },
  { value: 'marketplace', label: '진행 필요' },
]

const STATUS_OPTIONS = [
  { value: '', label: '전체 상태' },
  { value: 'open', label: '미처리 전체' },
  { value: 'requested', label: '접수' },
  { value: 'processing', label: '진행중' },
  { value: 'completed', label: '완료' },
  { value: 'rejected', label: '반려' },
  { value: 'withdrawn', label: '철회' },
]

const SORT_OPTIONS = [
  { value: 'open_first', label: '미처리 우선' },
  { value: 'latest', label: '최신순' },
]

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Seoul',
  }).format(new Date(value))
}

function elapsedLabel(value: string) {
  const diff = Date.now() - new Date(value).getTime()
  const hours = Math.max(Math.floor(diff / 1000 / 60 / 60), 0)
  if (hours < 1) return '1시간 이내'
  if (hours < 24) return `${hours}시간`
  return `${Math.floor(hours / 24)}일`
}

function statusClass(status: string) {
  if (status === 'completed') return 'bg-emerald-50 text-emerald-700 ring-emerald-200'
  if (status === 'processing') return 'bg-blue-50 text-blue-700 ring-blue-200'
  if (status === 'approved') return 'bg-indigo-50 text-indigo-700 ring-indigo-200'
  if (status === 'drafted') return 'bg-sky-50 text-sky-700 ring-sky-200'
  if (status === 'held') return 'bg-orange-50 text-orange-700 ring-orange-200'
  if (status === 'rejected' || status === 'failed') return 'bg-red-50 text-red-700 ring-red-200'
  return 'bg-amber-50 text-amber-700 ring-amber-200'
}

function buildReplyDraft(
  ticket: SerializableCsTicket,
  inspectionContext: {
    verdictLabel: string
    faultLabel: string
    memo: string
    photoCount: number
  } | null,
) {
  if (ticket.source === 'inquiry') {
    return [
      '안녕하세요. 문의해 주셔서 감사합니다.',
      '[확인 필요: 최신 상품·주문·배송·재고 정보를 확인해 답변을 작성해 주세요]',
    ].join('\n')
  }
  const saved = ticket.inspection
  const verdictLabel =
    inspectionContext?.verdictLabel
    ?? (saved ? CLAIM_INSPECTION_VERDICT_LABELS[saved.verdict] : '')
  const faultLabel =
    inspectionContext?.faultLabel
    ?? (saved ? CLAIM_INSPECTION_FAULT_LABELS[saved.faultParty] : '')
  const memoText = inspectionContext?.memo ?? saved?.memo ?? ''
  const photoCount = inspectionContext?.photoCount ?? saved?.photos.length ?? 0

  const lines = [
    `[${ticket.marketplaceName}] ${ticket.typeLabel} 건 물류 검수 결과 안내드립니다.`,
    ticket.marketplaceOrderId ? `주문번호: ${ticket.marketplaceOrderId}` : null,
    ticket.productName ? `상품: ${ticket.productName}` : null,
    verdictLabel ? `물류 검수 판정: ${verdictLabel}${faultLabel ? ` (${faultLabel})` : ''}` : null,
    memoText.trim() ? `검수 메모: ${memoText.trim()}` : null,
    photoCount > 0 ? `검수 사진: ${photoCount}장 등록됨` : null,
    '확인 후 처리 부탁드립니다.',
  ].filter(Boolean)
  return lines.join('\n')
}

function StatTile({
  label,
  value,
  tone,
}: {
  label: string
  value: number
  tone: string
}) {
  return (
    <div className="border-r border-gray-200 px-4 py-3 last:border-r-0">
      <div className="text-[11px] font-medium text-gray-500">{label}</div>
      <div className={`mt-1 text-xl font-semibold ${tone}`}>{value.toLocaleString('ko-KR')}</div>
    </div>
  )
}

export function CsWorkbench({
  tickets,
  stats,
  total,
  marketplaces,
  page,
  pageSize,
  basePath = '/cs',
  fixedSource,
  title = '상품검수 / CS 작업함',
  showBarcodeLookup = true,
  showInspectionTools = true,
  initialSelectedId = null,
  initialInquiryDraft = null,
  inquirySummary,
  replyStatus = 'active',
  filters,
}: CsWorkbenchProps) {
  const router = useRouter()
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId ?? tickets[0]?.id ?? null,
  )
  const [selectedSource, setSelectedSource] = useState<CsTicketSource | null>(
    tickets[0]?.source ?? null,
  )
  const [closedManually, setClosedManually] = useState(false)
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false)
  const [invalidatedBootstrap, setInvalidatedBootstrap] = useState(false)
  const [localTicketOverrides, setLocalTicketOverrides] = useState<
    Record<
      string,
      {
        status?: string
        statusLabel?: string
        inspection?: ClaimInspectionRecord | null
      }
    >
  >({})
  const [draftDirty, setDraftDirty] = useState(false)
  const [draftContext, setDraftContext] = useState<{
    verdictLabel: string
    faultLabel: string
    memo: string
    photoCount: number
  } | null>(null)
  const [copyMessage, setCopyMessage] = useState<string | null>(null)
  const [trackingNumber, setTrackingNumber] = useState('')
  const [barcodeOrder, setBarcodeOrder] = useState<BarcodeLookupOrder | null>(null)
  const [barcodeMessage, setBarcodeMessage] = useState<string | null>(null)
  const [barcodeSearching, setBarcodeSearching] = useState(false)
  const [orderModalTarget, setOrderModalTarget] = useState<{
    orderId: string | null
    fallback: CsOrderDetailFallback | null
  } | null>(null)
  const [loadedInquiryMeta, setLoadedInquiryMeta] = useState<
    Record<
      string,
      {
        question?: string
        images?: string[]
        attachments?: InquiryMediaAttachment[]
        sourceUrl?: string | null
        lastMediaReceivedAt?: string | null
        mediaShareRequestedAt?: string | null
        followUpMessages?: Array<{ text: string; receivedAt: string; mediaUrls?: string[] }>
      }
    >
  >({})
  const inquiryRowRefs = useRef(new Map<string, HTMLElement>())

  const handleInquiryMetaLoaded = useCallback(
    (meta: {
      id: string
      question?: string
      images?: string[]
      attachments?: InquiryMediaAttachment[]
      sourceUrl?: string | null
      lastMediaReceivedAt?: string | null
      mediaShareRequestedAt?: string | null
      followUpMessages?: Array<{ text: string; receivedAt: string; mediaUrls?: string[] }>
    }) => {
      setLoadedInquiryMeta((current) => {
        const prev = current[meta.id]
        const prevImages = prev?.images ?? []
        const nextImages = meta.images ?? []
        const sameImages =
          prevImages.length === nextImages.length
          && prevImages.every((url, idx) => url === nextImages[idx])
        const prevAtts = prev?.attachments ?? []
        const nextAtts = meta.attachments ?? []
        const sameAtts =
          prevAtts.length === nextAtts.length
          && prevAtts.every((att, idx) => att.url === nextAtts[idx]?.url && att.type === nextAtts[idx]?.type)
        if (
          prev
          && prev.question === meta.question
          && prev.sourceUrl === meta.sourceUrl
          && prev.lastMediaReceivedAt === meta.lastMediaReceivedAt
          && prev.mediaShareRequestedAt === meta.mediaShareRequestedAt
          && sameImages
          && sameAtts
        ) {
          return current
        }
        return {
          ...current,
          [meta.id]: {
            question: meta.question,
            images: meta.images,
            attachments: meta.attachments,
            sourceUrl: meta.sourceUrl,
            lastMediaReceivedAt: meta.lastMediaReceivedAt,
            mediaShareRequestedAt: meta.mediaShareRequestedAt,
            followUpMessages: meta.followUpMessages,
          },
        }
      })
    },
    [],
  )

  const totalPages = Math.max(Math.ceil(total / pageSize), 1)
  const sourceLocked = Boolean(fixedSource)
  const isInquiryMode = fixedSource === 'inquiry'
  const showCompletedHistory = isCompletedInquiryFilter(replyStatus)

  const mergedTickets = useMemo(
    () =>
      tickets
        .map((ticket) => {
          const override = localTicketOverrides[`${ticket.source}-${ticket.id}`]
          if (!override) return ticket
          const nextStatus = override.status ?? ticket.status
          const nextInspection =
            override.inspection !== undefined ? override.inspection : ticket.inspection
          return {
            ...ticket,
            status: nextStatus,
            statusLabel: override.statusLabel ?? ticket.statusLabel,
            inspection: nextInspection,
            needsLogistics:
              ticket.source === 'claim'
                ? nextInspection?.status !== 'done'
                : ticket.needsLogistics,
            needsMarketplaceReply:
              nextStatus !== 'completed' && nextStatus !== 'rejected' && nextStatus !== 'withdrawn',
          }
        })
        .filter((ticket) => {
          if (isInquiryMode && !showCompletedHistory && ticket.status === 'completed') {
            return false
          }
          return true
        }),
    [tickets, localTicketOverrides, isInquiryMode, showCompletedHistory],
  )

  const activeSelected = useMemo(() => {
    if (closedManually) return null
    if (selectedId) {
      const match = mergedTickets.find(
        (ticket) =>
          ticket.id === selectedId
          && (!selectedSource || ticket.source === selectedSource),
      )
      if (match) return match
    }
    return mergedTickets[0] ?? null
  }, [closedManually, mergedTickets, selectedId, selectedSource])

  const activeSelectedIndex = useMemo(() => {
    if (!activeSelected) return -1
    return mergedTickets.findIndex(
      (ticket) =>
        ticket.id === activeSelected.id && ticket.source === activeSelected.source,
    )
  }, [activeSelected, mergedTickets])

  const selectTicket = useCallback(
    (ticket: SerializableCsTicket, shouldScrollIntoView = false) => {
      if (activeSelected?.id === ticket.id && activeSelected.source === ticket.source) {
        setClosedManually(false)
        setMobileDetailOpen(true)
        return
      }
      if (
        draftDirty
        && !window.confirm('저장하지 않은 초안이 있습니다. 다른 문의로 이동하시겠습니까?')
      ) {
        return
      }
      setDraftDirty(false)
      setInvalidatedBootstrap(true)
      setClosedManually(false)
      setMobileDetailOpen(true)
      setSelectedId(ticket.id)
      setSelectedSource(ticket.source)
      if (shouldScrollIntoView) {
        const rowEl = inquiryRowRefs.current.get(`${ticket.source}-${ticket.id}`)
        if (rowEl && typeof rowEl.scrollIntoView === 'function') {
          rowEl.scrollIntoView({ block: 'nearest' })
        }
      }
    },
    [activeSelected, draftDirty],
  )

  const navigateRelativeTicket = useCallback(
    (delta: -1 | 1) => {
      if (mergedTickets.length === 0) return
      const currentIdx = activeSelectedIndex
      const nextIdx =
        currentIdx === -1
          ? delta > 0
            ? 0
            : mergedTickets.length - 1
          : currentIdx + delta
      if (nextIdx < 0 || nextIdx >= mergedTickets.length) return
      selectTicket(mergedTickets[nextIdx], true)
    },
    [activeSelectedIndex, mergedTickets, selectTicket],
  )

  useEffect(() => {
    if (!isInquiryMode || mergedTickets.length === 0) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target
        && (target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT'
          || target.isContentEditable)
      ) {
        return
      }

      if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault()
        navigateRelativeTicket(1)
      } else if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault()
        navigateRelativeTicket(-1)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isInquiryMode, mergedTickets.length, navigateRelativeTicket])

  const activeInquiryMeta =
    activeSelected?.source === 'inquiry' ? loadedInquiryMeta[activeSelected.id] : undefined
  const activeInquiryQuestion =
    activeSelected?.source === 'inquiry'
      ? (activeInquiryMeta?.question && activeInquiryMeta.question.trim().length > 0
          ? activeInquiryMeta.question
          : activeSelected.description)
      : null
  const activeInquiryAttachments = useMemo(() => {
    if (!activeSelected || activeSelected.source !== 'inquiry') return []
    return extractInquiryAttachments(
      {
        attachments: [
          ...(activeSelected.attachments ?? []),
          ...(activeInquiryMeta?.attachments ?? []),
        ],
        images: [
          ...(activeSelected.images ?? []),
          ...(activeInquiryMeta?.images ?? []),
        ],
      },
      activeInquiryQuestion,
    )
  }, [activeInquiryMeta?.attachments, activeInquiryMeta?.images, activeInquiryQuestion, activeSelected])
  const activeInquiryImages = useMemo(
    () => activeInquiryAttachments.map((item) => item.url),
    [activeInquiryAttachments],
  )
  const activeInquiryHasMedia = activeInquiryAttachments.length > 0
  const activeInquiryHasVideo = activeInquiryAttachments.some((item) => item.type === 'video')
  const activeInquiryLastMediaAt =
    activeInquiryMeta?.lastMediaReceivedAt ?? activeSelected?.lastMediaReceivedAt ?? null
  const activeInquiryMediaSharedAt =
    activeInquiryMeta?.mediaShareRequestedAt ?? activeSelected?.mediaShareRequestedAt ?? null
  const activeInquiryFollowUps = activeInquiryMeta?.followUpMessages ?? []
  const activeInquirySourceUrl = useMemo(() => {
    if (!activeSelected || activeSelected.source !== 'inquiry') return null
    const explicit = isSafeInquirySourceUrl(activeInquiryMeta?.sourceUrl)
      ? activeInquiryMeta.sourceUrl
      : isSafeInquirySourceUrl(activeSelected.sourceUrl)
        ? activeSelected.sourceUrl
        : null
    if (explicit) return explicit
    const resolved = resolveInquirySourceUrl({
      marketplaceId: activeSelected.marketplaceId,
      marketplaceInquiryId: activeSelected.marketplaceReferenceId,
      inquiryType: activeSelected.type,
      sourceUrl: activeSelected.sourceUrl,
    })
    return isSafeInquirySourceUrl(resolved) ? resolved : null
  }, [activeInquiryMeta?.sourceUrl, activeSelected])
  const activeInquirySourceDomain = useMemo(
    () => formatInquirySourceDomain(activeInquirySourceUrl),
    [activeInquirySourceUrl],
  )

  const canGoPrevTicket = activeSelectedIndex > 0
  const canGoNextTicket =
    mergedTickets.length > 0
    && (activeSelectedIndex === -1 || activeSelectedIndex < mergedTickets.length - 1)

  const replyDraft = activeSelected
    ? buildReplyDraft(activeSelected, showInspectionTools ? draftContext : null)
    : ''

  const confirmNavigationIfDirty = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      draftDirty
      && !window.confirm('저장하지 않은 답변 초안이 있습니다. 이동하시겠습니까?')
    ) {
      event.preventDefault()
      return
    }
    setDraftDirty(false)
  }

  const confirmFormSubmitIfDirty = (event: FormEvent<HTMLFormElement>) => {
    if (
      draftDirty
      && !window.confirm('저장하지 않은 답변 초안이 있습니다. 필터를 변경하시겠습니까?')
    ) {
      event.preventDefault()
      return
    }
    setDraftDirty(false)
  }

  const buildActiveQueryEntries = (): Array<[string, string]> => {
    const entries: Array<[string, string]> = []
    if (!isInquiryMode && filters.source && filters.source !== 'all') {
      entries.push(['source', filters.source])
    }
    if (filters.workstream && filters.workstream !== 'all') {
      entries.push(['workstream', filters.workstream])
    }
    if (filters.marketplace) {
      entries.push(['marketplace', filters.marketplace])
    }
    if (isInquiryMode) {
      if (replyStatus && replyStatus !== 'active') entries.push(['replyStatus', replyStatus])
    } else if (filters.status) {
      entries.push(['status', filters.status])
    }
    if (filters.search) {
      entries.push(['search', filters.search])
    }
    if (isInquiryMode && filters.hasMedia) {
      entries.push(['hasMedia', 'true'])
    }
    if (isInquiryMode && filters.sort && filters.sort !== 'open_first') {
      entries.push(['sort', filters.sort])
    }
    if (isInquiryMode && pageSize !== DEFAULT_INQUIRY_PAGE_SIZE) {
      entries.push(['pageSize', String(pageSize)])
    }
    return entries
  }

  const filterHref = (key: string, value: string) => {
    const sp = new URLSearchParams()
    for (const [filterKey, filterValue] of buildActiveQueryEntries()) {
      if (filterKey !== key && filterValue) sp.set(filterKey, filterValue)
    }
    if (value && !(key === 'replyStatus' && value === 'active')) sp.set(key, value)
    if (isInquiryMode) sp.set('page', '1')
    const qs = sp.toString()
    return `${basePath}${qs ? `?${qs}` : ''}`
  }

  const pageHref = (nextPage: number) => {
    const sp = new URLSearchParams()
    for (const [filterKey, filterValue] of buildActiveQueryEntries()) {
      if (filterValue) sp.set(filterKey, filterValue)
    }
    sp.set('page', String(nextPage))
    return `${basePath}?${sp.toString()}`
  }

  const pageSizeHref = (nextPageSize: number) => {
    const sp = new URLSearchParams()
    for (const [filterKey, filterValue] of buildActiveQueryEntries()) {
      if (filterKey !== 'pageSize' && filterValue) sp.set(filterKey, filterValue)
    }
    sp.set('pageSize', String(nextPageSize))
    sp.set('page', '1')
    return `${basePath}?${sp.toString()}`
  }

  const hasActiveInquiryFilters = Boolean(
    filters.marketplace
      || (replyStatus && replyStatus !== 'active')
      || filters.search.trim()
      || filters.hasMedia
      || (filters.workstream && filters.workstream !== 'all')
      || page > 1,
  )

  const scopedCompletedCount = useMemo(() => {
    if (!isInquiryMode || !inquirySummary) return 0
    if (filters.marketplace) {
      const row = inquirySummary.rows.find((item) => item.marketplaceId === filters.marketplace)
      return row?.counts.completed ?? 0
    }
    return inquirySummary.totals.completed
  }, [filters.marketplace, inquirySummary, isInquiryMode])

  async function copyReplyDraft() {
    await navigator.clipboard.writeText(replyDraft)
    setCopyMessage('마켓 회신 문구를 복사했습니다.')
  }

  async function searchBarcode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = trackingNumber.trim()
    if (!value) {
      setBarcodeMessage('송장 바코드를 스캔하거나 입력해주세요.')
      setBarcodeOrder(null)
      return
    }

    setBarcodeSearching(true)
    setBarcodeMessage(null)
    setBarcodeOrder(null)
    try {
      const res = await fetch(`/api/cs/barcode?trackingNumber=${encodeURIComponent(value)}`)
      const data = (await res.json().catch(() => null)) as {
        found?: boolean
        error?: string
        order?: BarcodeLookupOrder
      } | null
      if (!res.ok) {
        setBarcodeMessage(data?.error ?? '송장 조회에 실패했습니다.')
        return
      }
      if (!data?.found || !data.order) {
        setBarcodeMessage('해당 송장으로 출고된 주문을 찾지 못했습니다.')
        return
      }
      setBarcodeOrder(data.order)
      setBarcodeMessage('출고 주문을 찾았습니다.')
    } catch {
      setBarcodeMessage('송장 조회 중 네트워크 오류가 발생했습니다.')
    } finally {
      setBarcodeSearching(false)
    }
  }

  return (
    <div
      className={`flex flex-col ${
        isInquiryMode
          ? 'rounded border bg-white lg:h-[calc(100dvh-7.5rem)] lg:min-h-[600px] lg:overflow-hidden'
          : 'h-[calc(100vh-5.5rem)] min-h-[680px] overflow-hidden'
      }`}
    >
      <div
        className={`shrink-0 border-b bg-white ${
          isInquiryMode ? 'space-y-1.5 px-3 py-2' : 'px-5 py-4'
        }`}
      >
        {!isInquiryMode && (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-gray-950">{title}</h1>
            </div>
            <div className="overflow-hidden rounded border bg-white">
              <div className="grid grid-cols-5">
                <StatTile label="전체" value={stats.total} tone="text-gray-950" />
                <StatTile label="미처리" value={stats.open} tone="text-amber-700" />
                <StatTile label="물류 확인" value={stats.logistics} tone="text-blue-700" />
                <StatTile label="마켓 회신" value={stats.marketplaceReply} tone="text-red-700" />
                <StatTile label="완료" value={stats.completed} tone="text-emerald-700" />
              </div>
            </div>
          </div>
        )}

        {isInquiryMode && inquirySummary && (
          <InquiryMarketplaceSummary
            summary={inquirySummary}
            basePath={basePath}
            selectedMarketplace={filters.marketplace}
            selectedReplyStatus={replyStatus}
            search={filters.search}
            workstream={filters.workstream}
            sort={filters.sort}
            pageSize={pageSize}
            hasActiveFilters={hasActiveInquiryFilters}
            onBeforeNavigate={confirmNavigationIfDirty}
          />
        )}

        <form
          key={`${filters.source}-${filters.workstream}-${filters.marketplace}-${isInquiryMode ? replyStatus : filters.status}-${filters.search}-${filters.sort ?? ''}-${pageSize}`}
          action={basePath}
          onSubmit={confirmFormSubmitIfDirty}
          className={
            isInquiryMode
              ? 'flex flex-wrap items-center gap-1.5'
              : `mt-4 grid gap-2 ${
                  sourceLocked
                    ? 'lg:grid-cols-[180px_180px_200px_1fr_auto]'
                    : 'lg:grid-cols-[180px_180px_180px_180px_1fr_auto]'
                }`
          }
        >
          {isInquiryMode && (
            <h1 className="mr-1 shrink-0 text-sm font-semibold text-gray-950">{title}</h1>
          )}
          {!sourceLocked && (
            <select
              name="source"
              defaultValue={filters.source}
              className="h-8 rounded border px-2 text-sm"
            >
              {SOURCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          {!isInquiryMode && (
            <select
              name="workstream"
              defaultValue={filters.workstream}
              className="h-8 rounded border px-2 text-sm"
            >
              {WORKSTREAM_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          <select
            name="marketplace"
            defaultValue={filters.marketplace}
            aria-label="쇼핑몰 필터"
            className={
              isInquiryMode
                ? 'h-7 w-36 rounded border px-2 text-xs'
                : 'h-8 rounded border px-2 text-sm'
            }
          >
            <option value="">전체 몰</option>
            {marketplaces.map((marketplace) => (
              <option key={marketplace.value} value={marketplace.value}>
                {marketplace.label}
              </option>
            ))}
          </select>
          {isInquiryMode ? (
            <select
              name="replyStatus"
              defaultValue={replyStatus}
              aria-label="답변 상태 필터"
              className="h-7 w-40 rounded border px-2 text-xs"
            >
              {(showCompletedHistory
                ? INQUIRY_STATUS_FILTER_OPTIONS
                : ACTIVE_INQUIRY_STATUS_FILTER_OPTIONS
              ).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <select
              name="status"
              defaultValue={filters.status}
              className="h-8 rounded border px-2 text-sm"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          <select
            name="sort"
            defaultValue={filters.sort || 'open_first'}
            aria-label="정렬 순서"
            className={
              isInquiryMode
                ? 'h-7 w-28 rounded border px-2 text-xs'
                : 'h-8 rounded border px-2 text-sm'
            }
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className={isInquiryMode ? 'relative min-w-[180px] flex-1' : 'relative'}>
            <Search
              className={`pointer-events-none absolute left-2 text-gray-400 ${
                isInquiryMode ? 'top-1.5 h-3.5 w-3.5' : 'top-2 h-4 w-4'
              }`}
            />
            <Input
              name="search"
              defaultValue={filters.search}
              placeholder="주문번호, 고객명, 상품명, 내용 검색"
              className={isInquiryMode ? 'h-7 pl-7 text-xs' : 'pl-8'}
            />
          </div>
          {isInquiryMode && <input type="hidden" name="page" value="1" />}
          {isInquiryMode && filters.hasMedia && <input type="hidden" name="hasMedia" value="true" />}
          {isInquiryMode && pageSize !== DEFAULT_INQUIRY_PAGE_SIZE && (
            <input type="hidden" name="pageSize" value={String(pageSize)} />
          )}
          <Button type="submit" size="sm" className={isInquiryMode ? 'h-7 px-3 text-xs' : undefined}>
            검색
          </Button>
          {isInquiryMode && (
            <Link
              href={filterHref('hasMedia', filters.hasMedia ? '' : 'true')}
              onClick={confirmNavigationIfDirty}
              data-testid="inquiry-has-media-filter"
              aria-pressed={Boolean(filters.hasMedia)}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2.5 text-xs font-medium transition ${
                filters.hasMedia
                  ? 'border-indigo-700 bg-indigo-600 text-white'
                  : 'border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100'
              }`}
            >
              <span>📸 사진/영상 첨부만</span>
            </Link>
          )}
        </form>

        {!isInquiryMode && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {WORKSTREAM_OPTIONS.map((option) => (
              <Link
                key={option.value}
                href={filterHref('workstream', option.value === 'all' ? '' : option.value)}
                onClick={confirmNavigationIfDirty}
                className={`rounded px-2.5 py-1 text-xs font-medium ring-1 ${
                  (filters.workstream || 'all') === option.value
                    ? 'bg-gray-900 text-white ring-gray-900'
                    : 'bg-white text-gray-600 ring-gray-200 hover:bg-gray-50'
                }`}
              >
                {option.label}
              </Link>
            ))}
            <Link
              href={filterHref('status', filters.status === 'open' ? '' : 'open')}
              className={`rounded px-2.5 py-1 text-xs font-medium ring-1 ${
                filters.status === 'open'
                  ? 'bg-amber-600 text-white ring-amber-600'
                  : 'bg-amber-50 text-amber-800 ring-amber-200 hover:bg-amber-100'
              }`}
            >
              미처리만 보기 ({stats.open.toLocaleString('ko-KR')})
            </Link>
          </div>
        )}

        {showBarcodeLookup && (
          <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(360px,0.9fr)_1fr]">
            <section className="rounded-md border bg-gray-50 px-3 py-3">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-950">
                <Barcode className="h-4 w-4" />
                반품 송장 바코드 조회
              </div>
              <form onSubmit={searchBarcode} className="flex gap-2">
                <Input
                  value={trackingNumber}
                  onChange={(event) => setTrackingNumber(event.target.value)}
                  placeholder="기존 출고 송장번호 스캔"
                  className="bg-white"
                  autoComplete="off"
                />
                <Button type="submit" size="sm" disabled={barcodeSearching}>
                  {barcodeSearching ? '조회 중' : '조회'}
                </Button>
              </form>
              {barcodeMessage && <p className="mt-2 text-xs text-gray-600">{barcodeMessage}</p>}
            </section>

            <section className="rounded-md border bg-white px-3 py-3">
              {barcodeOrder ? (
                <div className="grid gap-3 text-sm lg:grid-cols-[1fr_1.4fr]">
                  <div>
                    <div className="flex items-center gap-2 font-semibold text-gray-950">
                      <PackageSearch className="h-4 w-4" />
                      {barcodeOrder.marketplaceName}
                    </div>
                    <dl className="mt-2 grid grid-cols-[72px_1fr] gap-y-1 text-xs">
                      <dt className="text-gray-500">주문번호</dt>
                      <dd className="font-mono text-gray-900">{barcodeOrder.marketplaceOrderId}</dd>
                      <dt className="text-gray-500">관리번호</dt>
                      <dd className="text-gray-900">#{barcodeOrder.internalNo}</dd>
                      <dt className="text-gray-500">수령자</dt>
                      <dd className="text-gray-900">
                        {barcodeOrder.recipientName} {barcodeOrder.recipientPhone ?? ''}
                      </dd>
                      <dt className="text-gray-500">송장</dt>
                      <dd className="text-gray-900">
                        {barcodeOrder.carrierName} {barcodeOrder.trackingNumber}
                      </dd>
                    </dl>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() =>
                        setOrderModalTarget({
                          orderId: barcodeOrder.orderId,
                          fallback: {
                            marketplaceName: barcodeOrder.marketplaceName,
                            marketplaceOrderId: barcodeOrder.marketplaceOrderId,
                            recipientName: barcodeOrder.recipientName,
                            trackingNumber: barcodeOrder.trackingNumber,
                            carrierName: barcodeOrder.carrierName,
                          },
                        })
                      }
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      주문 상세
                    </Button>
                  </div>
                  <div className="min-w-0">
                    <div className="mb-1 text-xs font-semibold text-gray-500">출고 상품</div>
                    <div className="max-h-28 space-y-1 overflow-auto">
                      {barcodeOrder.items.map((item) => (
                        <div key={item.id} className="rounded border bg-gray-50 px-2 py-1.5 text-xs">
                          <div data-no-translate className="truncate font-medium text-gray-900">
                            {item.lockedProductName ?? item.productName}
                          </div>
                          <div className="mt-0.5 text-gray-500">
                            {(item.lockedOptionName ?? item.optionText) ? (
                              <span data-no-translate>
                                {item.lockedOptionName ?? item.optionText}
                              </span>
                            ) : (
                              '옵션 없음'
                            )}{' '}
                            · {item.lockedQuantity ?? item.quantity}개
                            {item.sku && (
                              <>
                                {' '}
                                · <span data-no-translate>{item.sku}</span>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex h-full min-h-24 items-center text-sm text-gray-500">
                  반품 상품이 들어오면 기존 출고 송장 바코드를 스캔해 주문과 상품 구성을 바로 확인할 수 있습니다.
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      <div
        data-testid={isInquiryMode ? 'inquiry-split-layout' : undefined}
        className={`grid min-h-0 flex-1 bg-gray-50 ${
          isInquiryMode
            ? 'grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)] lg:overflow-hidden'
            : 'grid-cols-[minmax(760px,1fr)_420px]'
        }`}
      >
        {isInquiryMode ? (
          <div
            data-testid="inquiry-list-pane"
            className="flex min-h-0 min-w-0 flex-col bg-white lg:overflow-hidden"
          >
            {/* Compact Sticky List Toolbar: count + pageSize selector + quick prev/next inquiry */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b bg-gray-50/80 px-2.5 py-1.5 text-xs text-gray-600">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium tabular-nums text-gray-800">
                  {total === 0 ? 0 : (page - 1) * pageSize + 1}-{Math.min(page * pageSize, total)} /{' '}
                  {total.toLocaleString('ko-KR')}건
                </span>
                <div
                  role="group"
                  aria-label="페이지당 표시 건수"
                  className="inline-flex items-center overflow-hidden rounded border border-gray-200 bg-white"
                >
                  {INQUIRY_PAGE_SIZE_OPTIONS.map((size) => {
                    const active = pageSize === size
                    return (
                      <Link
                        key={size}
                        href={pageSizeHref(size)}
                        onClick={confirmNavigationIfDirty}
                        aria-current={active ? 'true' : undefined}
                        aria-label={`페이지당 ${size}개 보기`}
                        className={`px-1.5 py-0.5 text-[11px] font-medium tabular-nums transition ${
                          active
                            ? 'bg-gray-900 text-white'
                            : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                        }`}
                      >
                        {size}개
                      </Link>
                    )
                  })}
                </div>
              </div>

              <div className="flex items-center gap-1">
                {activeSelectedIndex >= 0 && (
                  <span className="text-[11px] tabular-nums text-gray-500">
                    {activeSelectedIndex + 1}/{mergedTickets.length}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => navigateRelativeTicket(-1)}
                  disabled={!canGoPrevTicket}
                  aria-label="이전 문의"
                  title="이전 문의 (↑ 또는 k)"
                  className="inline-flex items-center gap-0.5 rounded border border-gray-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronUp className="h-3 w-3" />
                  <span>이전 문의</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigateRelativeTicket(1)}
                  disabled={!canGoNextTicket}
                  aria-label="다음 문의"
                  title="다음 문의 (↓ 또는 j)"
                  className="inline-flex items-center gap-0.5 rounded border border-gray-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span>다음 문의</span>
                  <ChevronDown className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Independently Scrollable Compact Side Inquiry List */}
            <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-gray-100 bg-white">
              {mergedTickets.map((ticket) => {
                const rowKey = `${ticket.source}-${ticket.id}`
                const isSelected =
                  activeSelected?.id === ticket.id && activeSelected.source === ticket.source
                const rowPhotoCount = ticket.attachments?.length ?? ticket.images?.length ?? 0
                const rowHasVideo = Boolean(
                  ticket.hasVideo || ticket.attachments?.some((item) => item.type === 'video'),
                )
                return (
                  <div
                    key={rowKey}
                    ref={(node) => {
                      if (node) inquiryRowRefs.current.set(rowKey, node)
                      else inquiryRowRefs.current.delete(rowKey)
                    }}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    data-inquiry-row={ticket.id}
                    onClick={() => selectTicket(ticket)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        selectTicket(ticket)
                      }
                    }}
                    className={`cursor-pointer overflow-hidden border-l-2 px-2.5 py-2 transition hover:bg-gray-50 ${
                      isSelected
                        ? 'border-l-blue-600 bg-blue-50/75'
                        : ticket.needsHumanReview
                          ? 'border-l-amber-400 bg-amber-50/35'
                          : 'border-l-transparent'
                    }`}
                  >
                    {/* Line 1: marketplace badge + status + review/bot badge + timestamp */}
                    <div className="flex items-start justify-between gap-1.5 text-[11px]">
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <span className="inline-flex shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-slate-700">
                          {ticket.marketplaceName}
                        </span>
                        <span
                          className={`inline-flex shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ring-1 ${statusClass(
                            ticket.status,
                          )}`}
                        >
                          {ticket.statusLabel}
                        </span>
                        {ticket.needsHumanReview && (
                          <span className="inline-flex shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-900 ring-1 ring-amber-400">
                            확인 필요
                          </span>
                        )}
                        {ticket.draftAuthorType === 'bot' && ticket.status === 'drafted' && !ticket.needsHumanReview && (
                          <span className="inline-flex shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-sky-700 ring-1 ring-sky-200">
                            봇 초안
                          </span>
                        )}
                        {ticket.channelName && (
                          <span className="inline-flex max-w-[140px] truncate rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-900 ring-1 ring-amber-200">
                            [{ticket.channelName}]
                          </span>
                        )}
                        {rowPhotoCount > 0 && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-indigo-700 ring-1 ring-indigo-200">
                            📸 사진/영상 증빙 도착
                          </span>
                        )}
                        {rowHasVideo && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-purple-50 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-purple-800 ring-1 ring-purple-200">
                            🎥 영상 포함
                          </span>
                        )}
                      </div>
                      <span
                        className="shrink-0 pt-0.5 text-[10px] tabular-nums text-gray-500"
                        suppressHydrationWarning
                      >
                        {formatDateTime(ticket.requestedAt)}
                      </span>
                    </div>

                    {/* Line 2: 1-line truncated product/title + optional photo count pill */}
                    <div className="mt-1 flex items-center justify-between gap-1.5 text-xs">
                      {ticket.productName ? (
                        <span data-no-translate className="min-w-0 flex-1 truncate font-medium text-gray-950">
                          {ticket.productName}
                        </span>
                      ) : (
                        <span className="min-w-0 flex-1 truncate font-medium text-gray-950">
                          {ticket.title}
                        </span>
                      )}
                      {rowPhotoCount > 0 && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-indigo-700 ring-1 ring-indigo-200">
                          <Images className="h-2.5 w-2.5" />
                          {rowPhotoCount}
                        </span>
                      )}
                    </div>

                    {/* Line 3: 1-line truncated inquiry question preview */}
                    <p className="mt-0.5 truncate text-[11px] text-gray-600">
                      {ticket.description ?? '내용 없음'}
                    </p>
                  </div>
                )
              })}

              {mergedTickets.length === 0 && (
                replyStatus === 'active' && scopedCompletedCount > 0 ? (
                  <div className="flex min-h-44 flex-col items-center justify-center gap-2.5 px-4 py-8 text-center">
                    <p className="text-sm text-gray-600">
                      처리할 미완료 문의가 없습니다.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Link
                        href={filterHref('replyStatus', 'completed')}
                        onClick={confirmNavigationIfDirty}
                        className="inline-flex items-center rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 transition hover:bg-gray-50"
                      >
                        완료 내역 보기
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-44 items-center justify-center text-sm text-gray-500">
                    조건에 맞는 문의가 없습니다.
                  </div>
                )
              )}
            </div>

            {/* Pinned Compact Pagination Footer */}
            <div className="flex shrink-0 items-center justify-between border-t bg-white px-2.5 py-1.5 text-xs text-gray-600">
              <span className="tabular-nums" title="키보드 ↑/↓ 또는 j/k로 빠른 이동">
                페이지 {page} / {totalPages}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={page <= 1}
                  nativeButton={false}
                  render={
                    <Link
                      href={pageHref(Math.max(page - 1, 1))}
                      onClick={confirmNavigationIfDirty}
                    />
                  }
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  이전
                </Button>
                <span className="w-10 text-center text-[11px] tabular-nums">
                  {page}/{totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={page >= totalPages}
                  nativeButton={false}
                  render={
                    <Link
                      href={pageHref(Math.min(page + 1, totalPages))}
                      onClick={confirmNavigationIfDirty}
                    />
                  }
                >
                  다음
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="min-w-0 overflow-auto">
            <table className="min-w-full table-fixed border-b bg-white text-left text-sm">
              <thead className="sticky top-0 z-10 border-b bg-gray-50 text-xs font-medium text-gray-500">
                <tr>
                  <th className="w-32 px-3 py-2">상태</th>
                  <th className="w-24 px-3 py-2">유형</th>
                  <th className="w-28 px-3 py-2">쇼핑몰</th>
                  <th className="w-24 px-3 py-2">접수</th>
                  <th className="w-40 px-3 py-2">주문번호</th>
                  <th className="px-3 py-2">내용</th>
                  <th className="w-28 px-3 py-2">작업</th>
                </tr>
              </thead>
              <tbody className="divide-y bg-white">
                {mergedTickets.map((ticket) => (
                  <tr
                    key={`${ticket.source}-${ticket.id}`}
                    onClick={() => selectTicket(ticket)}
                    className={`cursor-pointer hover:bg-gray-50 ${
                      activeSelected?.id === ticket.id && activeSelected.source === ticket.source
                        ? 'bg-blue-50/70'
                        : ticket.needsHumanReview
                          ? 'bg-amber-50/40'
                          : ''
                    }`}
                  >
                    <td className="px-3 py-3 align-top">
                      <div className="flex flex-col items-start gap-1">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${statusClass(
                            ticket.status,
                          )}`}
                        >
                          {ticket.statusLabel}
                        </span>
                        {ticket.needsHumanReview && (
                          <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-400">
                            확인 필요
                          </span>
                        )}
                        {ticket.draftAuthorType === 'bot' && ticket.status === 'drafted' && !ticket.needsHumanReview && (
                          <span className="inline-flex rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 ring-1 ring-sky-200">
                            봇 초안
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 align-top text-gray-700">{ticket.typeLabel}</td>
                    <td className="px-3 py-3 align-top">
                      <div className="truncate font-medium text-gray-900">{ticket.marketplaceName}</div>
                      <div className="truncate text-xs text-gray-400">{ticket.marketplaceId}</div>
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="text-gray-900" suppressHydrationWarning>
                        {formatDateTime(ticket.requestedAt)}
                      </div>
                      <div className="text-xs text-gray-500" suppressHydrationWarning>
                        {elapsedLabel(ticket.requestedAt)}
                      </div>
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="truncate font-mono text-xs text-gray-900">
                        {ticket.marketplaceOrderId ?? '-'}
                      </div>
                      <div className="text-xs text-gray-400">
                        {ticket.internalNo ? `#${ticket.internalNo}` : ticket.marketplaceReferenceId}
                      </div>
                      {ticket.source === 'claim' && !ticket.orderId && (
                        <span className="mt-1 inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          원주문 미연동
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      {ticket.productName ? (
                        <div data-no-translate className="truncate font-medium text-gray-950">
                          {ticket.productName}
                        </div>
                      ) : (
                        <div className="truncate font-medium text-gray-950">{ticket.title}</div>
                      )}
                      <div className="mt-1 line-clamp-2 text-xs text-gray-500">
                        {ticket.description ?? '내용 없음'}
                      </div>
                      {ticket.inspection?.memo && (
                        <div className="mt-1 line-clamp-1 text-[11px] text-blue-700">
                          검수: {ticket.inspection.memo}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="flex flex-col gap-1">
                        {ticket.source === 'claim' && ticket.inspection?.status === 'done' ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" />
                            검수 완료 · {CLAIM_INSPECTION_VERDICT_LABELS[ticket.inspection.verdict]}
                          </span>
                        ) : ticket.needsLogistics ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                            <PackageCheck className="h-3 w-3" />
                            검수 대기
                          </span>
                        ) : null}
                        {ticket.inspection?.inventoryReflectedAt && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                            <ShieldCheck className="h-3 w-3" />
                            재고 반영됨
                          </span>
                        )}
                        {ticket.needsMarketplaceReply && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700">
                            <MessageSquareReply className="h-3 w-3" />
                            처리 필요
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {mergedTickets.length === 0 && (
                  <tr>
                    <td colSpan={7} className="h-52 text-center text-sm text-gray-500">
                      조건에 맞는 CS 건이 없습니다.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            <div className="flex items-center justify-between border-t bg-white px-4 py-3 text-sm text-gray-600">
              <span>
                {total === 0 ? 0 : (page - 1) * pageSize + 1}-{Math.min(page * pageSize, total)} /{' '}
                {total.toLocaleString('ko-KR')}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  nativeButton={false}
                  render={<Link href={pageHref(page - 1)} onClick={confirmNavigationIfDirty} />}
                >
                  이전
                </Button>
                <span className="w-16 text-center text-xs">
                  {page} / {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  nativeButton={false}
                  render={<Link href={pageHref(page + 1)} onClick={confirmNavigationIfDirty} />}
                >
                  다음
                </Button>
              </div>
            </div>
          </div>
        )}

        <aside
          data-testid={isInquiryMode ? 'inquiry-detail-pane' : undefined}
          className={`min-h-0 min-w-0 flex-col border-t bg-white lg:flex lg:border-l lg:border-t-0 ${
            isInquiryMode ? 'lg:overflow-hidden' : ''
          } ${
            mobileDetailOpen && activeSelected
              ? 'fixed inset-0 z-50 flex overflow-y-auto pb-[calc(1rem+env(safe-area-inset-bottom))] lg:static lg:z-auto lg:pb-0'
              : 'hidden'
          }`}
        >
          {activeSelected ? (
            <>
              {/* Mobile Fullscreen Sheet Back Bar (< lg) */}
              <div className="sticky top-0 z-20 flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur lg:hidden">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 active:bg-slate-200"
                >
                  <ChevronLeft className="h-4 w-4" />
                  목록으로
                </button>
                <span className="min-w-0 truncate text-xs font-semibold text-slate-600">
                  {activeSelected.marketplaceName}
                </span>
                {isInquiryMode && mergedTickets.length > 1 ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => navigateRelativeTicket(-1)}
                      disabled={!canGoPrevTicket}
                      aria-label="모바일 이전 문의"
                      className="flex h-11 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 disabled:opacity-35"
                    >
                      <ChevronUp className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateRelativeTicket(1)}
                      disabled={!canGoNextTicket}
                      aria-label="모바일 다음 문의"
                      className="flex h-11 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 disabled:opacity-35"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <span className="w-10" />
                )}
              </div>
              <div className={`shrink-0 border-b ${isInquiryMode ? 'px-4 py-3 lg:px-5' : 'px-4 py-3'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold text-gray-950">
                        {activeSelected.title}
                      </h2>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${statusClass(
                          activeSelected.status,
                        )}`}
                      >
                        {activeSelected.statusLabel}
                      </span>
                      {activeSelected.needsHumanReview && (
                        <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-400">
                          확인 필요
                        </span>
                      )}
                      {activeSelected.source === 'inquiry' && activeInquiryHasMedia && (
                        <span
                          data-testid="inquiry-detail-media-badge"
                          className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-800 ring-1 ring-indigo-200"
                        >
                          📸 사진/영상 증빙 도착
                        </span>
                      )}
                      {activeSelected.source === 'inquiry' && activeInquiryHasVideo && (
                        <span
                          data-testid="inquiry-detail-video-badge"
                          className="shrink-0 rounded-full bg-purple-50 px-2 py-0.5 text-xs font-semibold text-purple-800 ring-1 ring-purple-200"
                        >
                          🎥 영상 포함
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-500" suppressHydrationWarning>
                      <span className="font-medium text-gray-700">{activeSelected.marketplaceName}</span>
                      {activeSelected.channelName && (
                        <span className="inline-flex rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-amber-200">
                          [{activeSelected.channelName}]
                        </span>
                      )}
                      <span>· {formatDateTime(activeSelected.requestedAt)}</span>
                      {activeSelected.source === 'inquiry' && (
                        <span className="font-mono text-[11px] text-gray-400">
                          · {activeSelected.marketplaceReferenceId}
                        </span>
                      )}
                      {activeInquirySourceUrl && (
                        <a
                          href={activeInquirySourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="inquiry-origin-link"
                          title={`원본 문의 페이지 새 탭에서 열기 (${activeInquirySourceUrl})`}
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100 hover:text-indigo-900"
                        >
                          <span>원본 문의 열기</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          {activeInquirySourceDomain && (
                            <span className="hidden font-normal text-indigo-500 sm:inline">
                              · {activeInquirySourceDomain}
                            </span>
                          )}
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {isInquiryMode && mergedTickets.length > 1 && (
                      <>
                        <span className="mr-1 hidden text-[11px] text-gray-400 xl:inline">
                          ↑/↓ 또는 j/k
                        </span>
                        <button
                          type="button"
                          onClick={() => navigateRelativeTicket(-1)}
                          disabled={!canGoPrevTicket}
                          className="rounded border border-gray-200 p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-35"
                          aria-label="상세에서 이전 문의로 이동"
                          title="이전 문의 (↑ 또는 k)"
                        >
                          <ChevronUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateRelativeTicket(1)}
                          disabled={!canGoNextTicket}
                          className="rounded border border-gray-200 p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-35"
                          aria-label="상세에서 다음 문의로 이동"
                          title="다음 문의 (↓ 또는 j)"
                        >
                          <ChevronDown className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          draftDirty
                          && !window.confirm('저장하지 않은 초안이 있습니다. 상세를 닫으시겠습니까?')
                        ) {
                          return
                        }
                        setDraftDirty(false)
                        setInvalidatedBootstrap(true)
                        setClosedManually(true)
                      }}
                      className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                      aria-label="상세 닫기"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>

              <div
                className={`min-h-0 flex-1 overflow-y-auto ${
                  isInquiryMode ? 'space-y-4 px-5 py-4' : 'space-y-4 px-4 py-4'
                }`}
              >
                {isInquiryMode ? (
                  <section className="space-y-2 rounded-md border border-gray-200 bg-white px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-gray-500">주문 및 고객 정보</div>
                      {(activeSelected.orderId || activeSelected.marketplaceOrderId) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          onClick={() =>
                            setOrderModalTarget({
                              orderId: activeSelected.orderId,
                              fallback: {
                                marketplaceName: activeSelected.marketplaceName,
                                marketplaceOrderId: activeSelected.marketplaceOrderId,
                                marketplaceReferenceId: activeSelected.marketplaceReferenceId,
                                productName: activeSelected.productName,
                                optionName: activeSelected.optionName,
                                buyerName: activeSelected.buyerName,
                                recipientName: activeSelected.recipientName,
                                requestedAt: activeSelected.requestedAt,
                                description: activeInquiryQuestion ?? activeSelected.description,
                                processingMemo: activeSelected.processingMemo,
                              },
                            })
                          }
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          주문 상세
                        </Button>
                      )}
                    </div>
                    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                      <div className="min-w-0">
                        <dt className="text-[11px] font-medium text-gray-500">주문번호</dt>
                        <dd className="mt-0.5 truncate font-mono text-xs text-gray-900">
                          {activeSelected.marketplaceOrderId || activeSelected.orderId ? (
                            <button
                              type="button"
                              onClick={() =>
                                setOrderModalTarget({
                                  orderId: activeSelected.orderId,
                                  fallback: {
                                    marketplaceName: activeSelected.marketplaceName,
                                    marketplaceOrderId: activeSelected.marketplaceOrderId,
                                    marketplaceReferenceId: activeSelected.marketplaceReferenceId,
                                    productName: activeSelected.productName,
                                    optionName: activeSelected.optionName,
                                    buyerName: activeSelected.buyerName,
                                    recipientName: activeSelected.recipientName,
                                    requestedAt: activeSelected.requestedAt,
                                    description: activeInquiryQuestion ?? activeSelected.description,
                                    processingMemo: activeSelected.processingMemo,
                                  },
                                })
                              }
                              className="font-mono text-xs font-medium text-blue-700 underline-offset-2 hover:underline"
                            >
                              {activeSelected.marketplaceOrderId ?? '주문 요약 보기'}
                            </button>
                          ) : (
                            <span>-</span>
                          )}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[11px] font-medium text-gray-500">상품</dt>
                        <dd data-no-translate className="mt-0.5 break-words text-xs text-gray-900">
                          {activeSelected.productName ?? '-'}
                          {activeSelected.optionName && (
                            <span className="ml-1 text-gray-500">({activeSelected.optionName})</span>
                          )}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[11px] font-medium text-gray-500">고객</dt>
                        <dd className="mt-0.5 break-words text-xs text-gray-900">
                          {activeSelected.buyerName ?? activeSelected.recipientName ?? '-'}
                        </dd>
                      </div>
                    </dl>
                    {(activeSelected.answeredAt || activeSelected.answerText) && (
                      <dl className="grid grid-cols-[72px_1fr] gap-y-1.5 border-t border-gray-100 pt-2 text-xs">
                        {activeSelected.answeredAt && (
                          <>
                            <dt className="text-gray-500">답변일시</dt>
                            <dd className="text-gray-900">{formatDateTime(activeSelected.answeredAt)}</dd>
                          </>
                        )}
                        {activeSelected.answerText && (
                          <>
                            <dt className="text-gray-500">답변</dt>
                            <dd className="whitespace-pre-wrap break-words rounded bg-emerald-50/60 p-2 text-xs text-gray-900">
                              {activeSelected.answerText}
                            </dd>
                          </>
                        )}
                      </dl>
                    )}
                  </section>
                ) : (
                <section className="space-y-2">
                  <div className="text-xs font-semibold text-gray-500">주문 및 고객 정보</div>
                  <dl className="grid grid-cols-[90px_1fr] gap-y-1 text-sm">
                    <dt className="text-gray-500">주문번호</dt>
                    <dd className="font-mono text-xs text-gray-900">
                      {activeSelected.marketplaceOrderId || activeSelected.orderId ? (
                        <button
                          type="button"
                          onClick={() =>
                            setOrderModalTarget({
                              orderId: activeSelected.orderId,
                              fallback: {
                                marketplaceName: activeSelected.marketplaceName,
                                marketplaceOrderId: activeSelected.marketplaceOrderId,
                                marketplaceReferenceId: activeSelected.marketplaceReferenceId,
                                productName: activeSelected.productName,
                                optionName: activeSelected.optionName,
                                buyerName: activeSelected.buyerName,
                                recipientName: activeSelected.recipientName,
                                requestedAt: activeSelected.requestedAt,
                                description: activeSelected.description,
                                processingMemo: activeSelected.processingMemo,
                              },
                            })
                          }
                          className="font-mono text-xs font-medium text-blue-700 underline-offset-2 hover:underline"
                        >
                          {activeSelected.marketplaceOrderId ?? '주문 요약 보기'}
                        </button>
                      ) : (
                        <span>-</span>
                      )}
                      {activeSelected.source === 'claim' && !activeSelected.orderId && (
                        <span className="ml-1.5 inline-flex rounded bg-slate-100 px-1.5 py-0.5 font-sans text-[10px] font-medium text-slate-600">
                          원주문 미연동
                        </span>
                      )}
                    </dd>
                    <dt className="text-gray-500">상품</dt>
                    <dd data-no-translate className="text-gray-900">
                      {activeSelected.productName ?? '-'}
                      {activeSelected.optionName && (
                        <span className="ml-1 text-xs text-gray-500">({activeSelected.optionName})</span>
                      )}
                    </dd>
                    <dt className="text-gray-500">고객</dt>
                    <dd className="text-gray-900">
                      {activeSelected.buyerName ?? activeSelected.recipientName ?? '-'}
                    </dd>
                    {activeSelected.source !== 'inquiry' && (
                      <>
                        <dt className="text-gray-500">사유</dt>
                        <dd className="whitespace-pre-wrap text-gray-900">
                          {activeSelected.description ?? '-'}
                        </dd>
                        {activeSelected.processingMemo && (
                          <>
                            <dt className="text-gray-500">처리메모</dt>
                            <dd className="whitespace-pre-wrap text-xs text-gray-700">
                              {activeSelected.processingMemo}
                            </dd>
                          </>
                        )}
                      </>
                    )}
                    {activeSelected.answeredAt && (<> <dt className="text-gray-500">답변일시</dt><dd className="text-gray-900">{formatDateTime(activeSelected.answeredAt)}</dd> </>)}
                    {activeSelected.answerText && (<> <dt className="text-gray-500">답변</dt><dd className="whitespace-pre-wrap rounded bg-emerald-50/60 p-2 text-xs text-gray-900">{activeSelected.answerText}</dd> </>)}
                  </dl>
                  {activeSelected.source === 'claim' && (activeSelected.images?.length ?? 0) > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="text-[11px] font-medium text-gray-500">
                        고객 첨부 사진 ({activeSelected.images!.length}장)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {activeSelected.images!.map((url, idx) => (
                          <a
                            key={`${activeSelected.id}-cust-img-${idx}`}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block h-14 w-14 overflow-hidden rounded border bg-gray-50 hover:border-blue-400"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={url}
                              alt={`고객 첨부 사진 ${idx + 1}`}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {(activeSelected.orderId || activeSelected.marketplaceOrderId) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setOrderModalTarget({
                            orderId: activeSelected.orderId,
                            fallback: {
                              marketplaceName: activeSelected.marketplaceName,
                              marketplaceOrderId: activeSelected.marketplaceOrderId,
                              marketplaceReferenceId: activeSelected.marketplaceReferenceId,
                              productName: activeSelected.productName,
                              optionName: activeSelected.optionName,
                              buyerName: activeSelected.buyerName,
                              recipientName: activeSelected.recipientName,
                              requestedAt: activeSelected.requestedAt,
                              description: activeSelected.description,
                              processingMemo: activeSelected.processingMemo,
                            },
                          })
                        }
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        주문 상세
                      </Button>
                    )}
                    {activeSelected.source === 'claim' && (
                      <Button
                        variant="outline"
                        size="sm"
                        nativeButton={false}
                        render={
                          <Link
                            href={`/orders/claims?search=${encodeURIComponent(
                              activeSelected.marketplaceOrderId ?? activeSelected.marketplaceReferenceId,
                            )}`}
                          />
                        }
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        클레임 관리에서 보기
                      </Button>
                    )}
                  </div>
                </section>
                )}

                {activeSelected.source === 'inquiry' && (
                  <section className="space-y-3 rounded-md border border-gray-200 bg-gray-50/80 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-gray-700">
                      <div className="flex items-center gap-2">
                        <span>문의 원문</span>
                        {activeInquiryImages.length > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 ring-1 ring-indigo-200">
                            <Images className="h-3 w-3" />
                            첨부 {activeInquiryImages.length}장
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] font-normal text-gray-400">
                        {activeSelected.marketplaceReferenceId}
                      </span>
                    </div>
                    <div
                      data-testid="inquiry-full-question"
                      className="whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-900"
                    >
                      {activeInquiryQuestion || '-'}
                    </div>
                    {activeInquiryFollowUps.length > 0 && (
                      <div className="space-y-1.5 rounded border border-indigo-100 bg-white p-2.5 text-xs">
                        <div className="font-semibold text-indigo-800">
                          후속 고객 메시지 ({activeInquiryFollowUps.length}건)
                        </div>
                        {activeInquiryFollowUps.map((msg, idx) => (
                          <div key={`followup-${idx}`} className="border-t border-gray-100 pt-1.5 first:border-t-0 first:pt-0">
                            <div className="text-[11px] text-gray-400">
                              {formatDateTime(msg.receivedAt)}
                            </div>
                            <p className="whitespace-pre-wrap break-words text-gray-800">{msg.text}</p>
                          </div>
                        ))}
                      </div>
                    )}
                    <InquiryAttachmentGallery
                      inquiryId={activeSelected.id}
                      images={activeInquiryImages}
                      attachments={activeInquiryAttachments}
                      lastMediaReceivedAt={activeInquiryLastMediaAt}
                      mediaShareRequestedAt={activeInquiryMediaSharedAt}
                    />
                  </section>
                )}

                {showInspectionTools && activeSelected.source === 'claim' && (
                  <ClaimInspectionPanel
                    key={activeSelected.id}
                    claimId={activeSelected.id}
                    claimType={activeSelected.type}
                    claimStatus={activeSelected.status}
                    orderId={activeSelected.orderId}
                    initialInspection={activeSelected.inspection ?? null}
                    onDraftContextChange={setDraftContext}
                    onInspectionSaved={({ claimStatus: nextStatus, inspection: nextInspection }) => {
                      setLocalTicketOverrides((current) => ({
                        ...current,
                        [`claim-${activeSelected.id}`]: {
                          status: nextStatus,
                          statusLabel:
                            CLAIM_STATUS_LABELS[nextStatus as ClaimStatus] ?? nextStatus,
                          inspection: nextInspection,
                        },
                      }))
                      router.refresh()
                    }}
                    onStatusChanged={(nextStatus) => {
                      setLocalTicketOverrides((current) => ({
                        ...current,
                        [`claim-${activeSelected.id}`]: {
                          ...current[`claim-${activeSelected.id}`],
                          status: nextStatus,
                          statusLabel: CLAIM_STATUS_LABELS[nextStatus] ?? nextStatus,
                        },
                      }))
                      router.refresh()
                    }}
                  />
                )}

                {activeSelected.source === 'inquiry' ? (
                  <InquiryDraft
                    key={activeSelected.id}
                    id={activeSelected.id}
                    marketplaceId={activeSelected.marketplaceId}
                    channelName={activeSelected.channelName}
                    sourceUrl={activeInquirySourceUrl}
                    initialInquiryId={initialInquiryDraft?.inquiryId}
                    initialData={!invalidatedBootstrap ? initialInquiryDraft?.data : null}
                    onDirtyChange={setDraftDirty}
                    onInquiryMetaLoaded={handleInquiryMetaLoaded}
                    onStateSynced={(nextState: InquiryReplyState, nextLabel: string) => {
                      setLocalTicketOverrides((current) => ({
                        ...current,
                        [`${activeSelected.source}-${activeSelected.id}`]: {
                          status: nextState,
                          statusLabel: nextLabel,
                        },
                      }))
                      router.refresh()
                    }}
                  />
                ) : (
                  <section className="space-y-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-gray-950">
                      <Send className="h-4 w-4" />
                      클레임 몰 처리 참고 문구
                    </div>
                    {activeSelected.source === 'claim' && (
                      <p className="text-xs text-amber-800">
                        복사는 몰 처리나 결과 확인이 아닙니다. 각 몰에서 직접 확인하세요.
                      </p>
                    )}
                    <textarea
                      value={replyDraft}
                      readOnly
                      rows={6}
                      className="w-full resize-none rounded border bg-gray-50 px-2 py-2 text-sm text-gray-700"
                    />
                    <div className="flex gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={copyReplyDraft}>
                        <Clipboard className="h-3.5 w-3.5" />
                        문구 복사
                      </Button>
                    </div>
                    {copyMessage && <p className="text-xs text-gray-600">{copyMessage}</p>}
                  </section>
                )}
              </div>
            </>
          ) : (
            <div className="flex h-full min-h-48 items-center justify-center px-8 text-center text-sm text-gray-500">
              왼쪽 목록에서 CS 건을 선택하면 주문, 문의 원문, 수기 답변 및 승인 관리가 표시됩니다.
            </div>
          )}
        </aside>
      </div>
      <CsOrderDetailModal
        open={Boolean(orderModalTarget)}
        onClose={() => setOrderModalTarget(null)}
        orderId={orderModalTarget?.orderId ?? null}
        fallback={orderModalTarget?.fallback ?? null}
      />
    </div>
  )
}
