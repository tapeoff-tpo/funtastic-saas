'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowRight,
  Box,
  CheckCircle2,
  Clock,
  Edit3,
  FileSpreadsheet,
  Loader2,
  PhoneCall,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import type {
  Freight24OrderStatus,
  TradeCustomsStatus,
  TradeDispatchStatus,
  TradeLoadingType,
  TradePickleCallStatus,
  TradeShipmentView,
  TradeShipmentsSummary,
} from '@/lib/trade/trade-shipments'
import type { TradeFreight24OrderEntry } from '@/lib/db/schema'

type PipelineFilterKey = 'all' | 'customs' | 'dispatch' | 'pickle' | 'eta'

const CUSTOMS_LABELS: Record<TradeCustomsStatus, { label: string; className: string }> = {
  pending: { label: '통관대기', className: 'border-slate-200 bg-slate-100 text-slate-700' },
  in_clearance: { label: '통관진행중', className: 'border-sky-200 bg-sky-50 text-sky-800' },
  cleared: { label: '수입신고 수리', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  hold: { label: '검사/보류', className: 'border-red-200 bg-red-50 text-red-800' },
}

const DISPATCH_LABELS: Record<TradeDispatchStatus, { label: string; className: string }> = {
  none: { label: '미배차', className: 'border-slate-200 bg-slate-100 text-slate-600' },
  quoted: { label: '견적확인', className: 'border-indigo-200 bg-indigo-50 text-indigo-800' },
  registered: { label: '화물24 배차중', className: 'border-amber-200 bg-amber-50 text-amber-800' },
  assigned: { label: '배차확정', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  driver_confirmed: { label: '기사확정', className: 'border-teal-200 bg-teal-50 text-teal-800' },
  cancelled: { label: '배차취소', className: 'border-red-200 bg-red-50 text-red-700' },
  completed: { label: '운송완료', className: 'border-emerald-300 bg-emerald-100 text-emerald-900' },
}

const PICKLE_LABELS: Record<TradePickleCallStatus, { label: string; className: string }> = {
  none: { label: '미통화', className: 'border-slate-200 bg-slate-100 text-slate-600' },
  pending: { label: '통화예정', className: 'border-amber-200 bg-amber-50 text-amber-800' },
  calling: { label: '통화중', className: 'border-sky-200 bg-sky-50 text-sky-800' },
  completed: { label: '통화완료', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  no_answer: { label: '부재중', className: 'border-orange-200 bg-orange-50 text-orange-800' },
  declined: { label: '기사거절', className: 'border-red-200 bg-red-50 text-red-800' },
  failed: { label: '통화실패', className: 'border-red-200 bg-red-50 text-red-700' },
}

const ORDER_STATUS_LABELS: Record<Freight24OrderStatus, { label: string; className: string }> = {
  registered: { label: '배차대기', className: 'border-sky-200 bg-sky-50 text-sky-700' },
  adopted: { label: '선배차 채택', className: 'border-emerald-300 bg-emerald-50 text-emerald-800 font-semibold' },
  assigned: { label: '배차확정', className: 'border-emerald-300 bg-emerald-50 text-emerald-800 font-semibold' },
  cancelled_competing: { label: '경합 취소', className: 'border-amber-200 bg-amber-50 text-amber-800 line-through' },
  cancelled: { label: '취소', className: 'border-slate-200 bg-slate-100 text-slate-500 line-through' },
  completed: { label: '운송완료', className: 'border-emerald-300 bg-emerald-100 text-emerald-900' },
}

function formatKstDateTime(iso?: string | null): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d)
}

function toKstDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

function formatKrw(amount?: number | null): string {
  if (amount == null || !Number.isFinite(amount)) return '-'
  return `${amount.toLocaleString('ko-KR')}원`
}

interface EditorDraft {
  id?: string
  chinaOutboundShipmentId?: string | null
  title: string
  blNumber: string
  shipmentCode: string
  departureDate: string
  expectedArrivalDate: string
  cartonCount: string
  cbm: string
  grossWeightKg: string
  loadingType: TradeLoadingType
  forwarderName: string
  customsStatus: TradeCustomsStatus
  customsClearedAt: string
  cargoMtNo: string
  customsProgressSummary: string
  dispatchStatus: TradeDispatchStatus
  freight24OrderIds: TradeFreight24OrderEntry[]
  confirmedVehicleType: string
  confirmedTonnage: string
  initialFareKrw: string
  agreedFareKrw: string
  driverName: string
  vehicleNumber: string
  driverPhone: string
  pickleCallStatus: TradePickleCallStatus
  bulkManualConfirmed: '' | 'true' | 'false'
  pickupLocation: string
  pickupEta: string
  arrivalLocation: string
  arrivalEta: string
  callSummary: string
  memo: string
}

function createEmptyDraft(): EditorDraft {
  return {
    title: '',
    blNumber: '',
    shipmentCode: '',
    departureDate: '',
    expectedArrivalDate: '',
    cartonCount: '',
    cbm: '',
    grossWeightKg: '',
    loadingType: 'bulk_manual',
    forwarderName: '',
    customsStatus: 'pending',
    customsClearedAt: '',
    cargoMtNo: '',
    customsProgressSummary: '',
    dispatchStatus: 'none',
    freight24OrderIds: [],
    confirmedVehicleType: '',
    confirmedTonnage: '',
    initialFareKrw: '',
    agreedFareKrw: '',
    driverName: '',
    vehicleNumber: '',
    driverPhone: '',
    pickleCallStatus: 'none',
    bulkManualConfirmed: '',
    pickupLocation: '인천 항동7가',
    pickupEta: '',
    arrivalLocation: '광주 직동창고',
    arrivalEta: '',
    callSummary: '',
    memo: '',
  }
}

function shipmentToDraft(s: TradeShipmentView): EditorDraft {
  return {
    id: s.id,
    chinaOutboundShipmentId: s.chinaOutboundShipmentId,
    title: s.title,
    blNumber: s.blNumber ?? '',
    shipmentCode: s.shipmentCode ?? '',
    departureDate: s.departureDate ?? '',
    expectedArrivalDate: s.expectedArrivalDate ?? '',
    cartonCount: s.cartonCount != null ? String(s.cartonCount) : '',
    cbm: s.cbm != null ? String(s.cbm) : '',
    grossWeightKg: s.grossWeightKg != null ? String(s.grossWeightKg) : '',
    loadingType: s.loadingType,
    forwarderName: s.forwarderName ?? '',
    customsStatus: s.customsStatus,
    customsClearedAt: toKstDatetimeLocalValue(s.customsClearedAt),
    cargoMtNo: s.cargoMtNo ?? '',
    customsProgressSummary: s.customsProgressSummary ?? '',
    dispatchStatus: s.dispatchStatus,
    freight24OrderIds: s.freight24OrderIds.map((o) => ({ ...o })),
    confirmedVehicleType: s.confirmedVehicleType ?? '',
    confirmedTonnage: s.confirmedTonnage ?? '',
    initialFareKrw: s.initialFareKrw != null ? String(s.initialFareKrw) : '',
    agreedFareKrw: s.agreedFareKrw != null ? String(s.agreedFareKrw) : '',
    driverName: s.driverName ?? '',
    vehicleNumber: s.vehicleNumber ?? '',
    driverPhone: s.driverPhoneMasked ?? '',
    pickleCallStatus: s.pickleCallStatus,
    bulkManualConfirmed:
      s.bulkManualConfirmed === true ? 'true' : s.bulkManualConfirmed === false ? 'false' : '',
    pickupLocation: s.pickupLocation || '인천 항동7가',
    pickupEta: toKstDatetimeLocalValue(s.pickupEta),
    arrivalLocation: s.arrivalLocation || '광주 직동창고',
    arrivalEta: toKstDatetimeLocalValue(s.arrivalEta),
    callSummary: s.callSummary ?? '',
    memo: s.memo ?? '',
  }
}

export function TradeShipmentsPipelineBoard({
  initialShipments,
  initialSummary,
  initialUnipassConfigured,
}: {
  initialShipments: TradeShipmentView[]
  initialSummary: TradeShipmentsSummary
  initialUnipassConfigured: boolean
}) {
  const [shipments, setShipments] = useState<TradeShipmentView[]>(initialShipments)
  const [summary, setSummary] = useState<TradeShipmentsSummary>(initialSummary)
  const [unipassConfigured, setUnipassConfigured] = useState<boolean>(initialUnipassConfigured)
  const [filter, setFilter] = useState<PipelineFilterKey>('all')
  const [bulkManualOnly, setBulkManualOnly] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [unipassNotice, setUnipassNotice] = useState<string>('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [draft, setDraft] = useState<EditorDraft>(createEmptyDraft)
  const [saving, setSaving] = useState(false)

  // Quick-add row for Freight24 competitive order inside editor
  const [newOrderId, setNewOrderId] = useState('')
  const [newOrderTonnage, setNewOrderTonnage] = useState('')
  const [newOrderVehicleType, setNewOrderVehicleType] = useState('')
  const [newOrderStatus, setNewOrderStatus] = useState<Freight24OrderStatus>('registered')
  const [newOrderFare, setNewOrderFare] = useState('')
  const [newOrderCancelReason, setNewOrderCancelReason] = useState('')

  async function reloadShipments() {
    setRefreshing(true)
    try {
      const res = await fetch('/api/bot/trade/shipments?limit=100', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || '항차 목록을 불러오지 못했습니다.')
      setShipments(data.shipments ?? [])
      if (data.summary) setSummary(data.summary)
      if (typeof data.unipassConfigured === 'boolean') setUnipassConfigured(data.unipassConfigured)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '항차 목록을 불러오지 못했습니다.')
    } finally {
      setRefreshing(false)
    }
  }

  async function handleUnipassSync(shipment: TradeShipmentView) {
    setSyncingId(shipment.id)
    setUnipassNotice('')
    try {
      const res = await fetch(`/api/bot/trade/shipments/${encodeURIComponent(shipment.id)}/unipass-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blNumber: shipment.blNumber, cargoMtNo: shipment.cargoMtNo }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || '유니패스 조회에 실패했습니다.')
      if (!data.configured) {
        setUnipassConfigured(false)
        setUnipassNotice(data.message)
        toast.info(data.message)
        return
      }
      if (data.synced) {
        toast.success(data.message || '유니패스 통관 정보를 갱신했습니다.')
        await reloadShipments()
      } else {
        toast.info(data.message || '유니패스 조회 결과가 없습니다.')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '유니패스 조회 중 오류가 발생했습니다.')
    } finally {
      setSyncingId(null)
    }
  }

  function openNewModal() {
    setDraft(createEmptyDraft())
    setNewOrderId('')
    setNewOrderTonnage('')
    setNewOrderVehicleType('')
    setNewOrderStatus('registered')
    setNewOrderFare('')
    setNewOrderCancelReason('')
    setEditorOpen(true)
  }

  function openEditModal(shipment: TradeShipmentView) {
    setDraft(shipmentToDraft(shipment))
    setNewOrderId('')
    setNewOrderTonnage('')
    setNewOrderVehicleType('')
    setNewOrderStatus('registered')
    setNewOrderFare('')
    setNewOrderCancelReason('')
    setEditorOpen(true)
  }

  function addFreight24OrderToDraft() {
    const id = newOrderId.trim()
    if (!id) {
      toast.error('화물24 오더번호를 입력해주세요.')
      return
    }
    const fareNum = newOrderFare.trim() ? Number(newOrderFare.replace(/,/g, '')) : null
    const entry: TradeFreight24OrderEntry = {
      orderId: id,
      tonnage: newOrderTonnage.trim() || null,
      vehicleType: newOrderVehicleType.trim() || null,
      status: newOrderStatus,
      fareKrw: fareNum != null && Number.isFinite(fareNum) && fareNum >= 0 ? Math.round(fareNum) : null,
      cancelReason: newOrderCancelReason.trim() || null,
    }
    setDraft((cur) => ({
      ...cur,
      freight24OrderIds: [
        ...cur.freight24OrderIds.filter((o) => o.orderId !== id),
        entry,
      ],
    }))
    setNewOrderId('')
    setNewOrderTonnage('')
    setNewOrderVehicleType('')
    setNewOrderStatus('registered')
    setNewOrderFare('')
    setNewOrderCancelReason('')
  }

  function updateDraftOrderStatus(orderId: string, nextStatus: Freight24OrderStatus) {
    setDraft((cur) => ({
      ...cur,
      freight24OrderIds: cur.freight24OrderIds.map((o) =>
        o.orderId === orderId ? { ...o, status: nextStatus } : o,
      ),
    }))
  }

  function removeDraftOrder(orderId: string) {
    setDraft((cur) => ({
      ...cur,
      freight24OrderIds: cur.freight24OrderIds.filter((o) => o.orderId !== orderId),
    }))
  }

  async function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    if (!draft.title.trim() && !draft.blNumber.trim() && !draft.shipmentCode.trim()) {
      toast.error('항차명 또는 B/L 번호 중 하나 이상을 입력해주세요.')
      return
    }
    setSaving(true)
    try {
      const payload: Record<string, unknown> = {
        ...(draft.id ? { id: draft.id } : {}),
        ...(draft.chinaOutboundShipmentId
          ? { chinaOutboundShipmentId: draft.chinaOutboundShipmentId }
          : {}),
        title: draft.title.trim() || draft.blNumber.trim() || draft.shipmentCode.trim(),
        blNumber: draft.blNumber.trim() || null,
        shipmentCode: draft.shipmentCode.trim() || null,
        departureDate: draft.departureDate || null,
        expectedArrivalDate: draft.expectedArrivalDate || null,
        cartonCount: draft.cartonCount.trim() ? Number(draft.cartonCount) : null,
        cbm: draft.cbm.trim() ? Number(draft.cbm) : null,
        grossWeightKg: draft.grossWeightKg.trim() ? Number(draft.grossWeightKg) : null,
        loadingType: draft.loadingType,
        forwarderName: draft.forwarderName.trim() || null,
        customsStatus: draft.customsStatus,
        customsClearedAt: draft.customsClearedAt || null,
        cargoMtNo: draft.cargoMtNo.trim() || null,
        customsProgressSummary: draft.customsProgressSummary.trim() || null,
        dispatchStatus: draft.dispatchStatus,
        freight24OrderIds: draft.freight24OrderIds,
        replaceFreight24Orders: true,
        confirmedVehicleType: draft.confirmedVehicleType.trim() || null,
        confirmedTonnage: draft.confirmedTonnage.trim() || null,
        initialFareKrw: draft.initialFareKrw.trim() ? Number(draft.initialFareKrw) : null,
        agreedFareKrw: draft.agreedFareKrw.trim() ? Number(draft.agreedFareKrw) : null,
        driverName: draft.driverName.trim() || null,
        vehicleNumber: draft.vehicleNumber.trim() || null,
        driverPhone: draft.driverPhone.trim() || null,
        pickleCallStatus: draft.pickleCallStatus,
        bulkManualConfirmed:
          draft.bulkManualConfirmed === 'true'
            ? true
            : draft.bulkManualConfirmed === 'false'
              ? false
              : null,
        pickupLocation: draft.pickupLocation.trim() || '인천 항동7가',
        pickupEta: draft.pickupEta || null,
        arrivalLocation: draft.arrivalLocation.trim() || '광주 직동창고',
        arrivalEta: draft.arrivalEta || null,
        callSummary: draft.callSummary.trim() || null,
        memo: draft.memo.trim() || null,
      }

      const res = await fetch('/api/bot/trade/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || '항차 정보를 저장하지 못했습니다.')
      toast.success(draft.id ? '항차 파이프라인 정보를 저장했습니다.' : '신규 무역 항차를 등록했습니다.')
      setEditorOpen(false)
      await reloadShipments()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '저장 중 오류가 발생했습니다.')
    } finally {
      setSaving(false)
    }
  }

  const filteredShipments = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    return shipments.filter((s) => {
      if (bulkManualOnly && s.loadingType !== 'bulk_manual') return false
      if (filter === 'customs' && !(s.customsStatus === 'in_clearance' || s.customsStatus === 'cleared')) {
        return false
      }
      if (
        filter === 'dispatch'
        && !['quoted', 'registered', 'assigned', 'driver_confirmed', 'completed'].includes(s.dispatchStatus)
      ) {
        return false
      }
      if (filter === 'pickle' && !(s.pickleCallStatus === 'completed' && s.bulkManualConfirmed !== false)) {
        return false
      }
      if (filter === 'eta' && !(s.arrivalEta || s.expectedArrivalDate)) {
        return false
      }
      if (q) {
        const hay = [
          s.title,
          s.blNumber,
          s.shipmentCode,
          s.cargoMtNo,
          s.forwarderName,
          s.driverName,
          s.vehicleNumber,
          s.customsProgressSummary,
          s.callSummary,
          ...s.freight24OrderIds.map((o) => o.orderId),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [shipments, filter, bulkManualOnly, searchText])

  const summaryCards: Array<{
    key: PipelineFilterKey
    title: string
    value: number
    sub: string
    accent: string
  }> = [
    {
      key: 'all',
      title: '전체 항차',
      value: summary.total,
      sub: `무파레트 까대기 ${summary.bulkManualCount}건`,
      accent: 'border-slate-200',
    },
    {
      key: 'customs',
      title: '통관진행 / 수리완료',
      value: summary.customsInProgressOrCleared,
      sub: `수리완료 ${summary.customsCleared}건 · 보류 ${summary.customsHold}건`,
      accent: 'border-emerald-200',
    },
    {
      key: 'dispatch',
      title: '화물24 배차중 / 배차확정',
      value: summary.dispatchActiveOrConfirmed,
      sub: `배차확정 ${summary.dispatchConfirmed}건`,
      accent: 'border-amber-200',
    },
    {
      key: 'pickle',
      title: '기사통화 · 까대기 확인완료',
      value: summary.pickleConfirmed,
      sub: '피클 통화 완료 기준',
      accent: 'border-teal-200',
    },
    {
      key: 'eta',
      title: '입고예정 ETA',
      value: summary.upcomingEtaCount,
      sub: '도착 예정일/시각 등록',
      accent: 'border-sky-200',
    },
  ]

  return (
    <section className="space-y-4" aria-label="무역 통관·배차·입고 파이프라인">
      {/* Top KPI / Filter Summary Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {summaryCards.map((card) => {
          const active = filter === card.key
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => setFilter(card.key)}
              aria-pressed={active}
              className={`rounded-lg border bg-background p-3.5 text-left transition-all ${
                active
                  ? 'border-primary ring-2 ring-primary/20'
                  : `${card.accent} hover:border-slate-300 hover:bg-muted/30`
              }`}
            >
              <p className="text-xs font-medium text-muted-foreground">{card.title}</p>
              <p className="mt-1 text-2xl font-bold tabular-nums">{card.value}건</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{card.sub}</p>
            </button>
          )
        })}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-background p-3">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <input
            aria-label="무역 항차 검색"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="B/L 번호, 항차명, 화물24 오더번호, 기사/차량번호 검색"
            className="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-sm"
          />
        </div>
        <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-orange-200 bg-orange-50/70 px-3 text-xs font-medium text-orange-900">
          <input
            type="checkbox"
            checked={bulkManualOnly}
            onChange={(e) => setBulkManualOnly(e.target.checked)}
            className="size-3.5 accent-orange-600"
          />
          무파레트 까대기만
        </label>
        <span
          className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs ${
            unipassConfigured
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-slate-200 bg-slate-50 text-slate-600'
          }`}
        >
          <ShieldCheck className="size-3.5" />
          {unipassConfigured ? '유니패스 API 연동 활성' : '유니패스: 오카 봇 자동 푸시 연동 중'}
        </span>
        <button
          type="button"
          onClick={() => void reloadShipments()}
          disabled={refreshing}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          새로고침
        </button>
        <button
          type="button"
          onClick={openNewModal}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:opacity-90"
        >
          <Plus className="size-3.5" />
          신규 항차(B/L) 등록
        </button>
      </div>

      {unipassNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"
        >
          <span>{unipassNotice}</span>
          <button type="button" onClick={() => setUnipassNotice('')} aria-label="안내 닫기">
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Voyage 4-Stage Pipeline Cards */}
      {filteredShipments.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-background p-10 text-center text-sm text-muted-foreground">
          조건에 맞는 무역 항차가 없습니다. 상단 <strong>신규 항차(B/L) 등록</strong> 또는 오카 봇 API로 항차를 등록해 주세요.
        </div>
      ) : (
        <div className="space-y-3">
          {filteredShipments.map((shipment) => {
            const customsBadge = CUSTOMS_LABELS[shipment.customsStatus]
            const dispatchBadge = DISPATCH_LABELS[shipment.dispatchStatus]
            const pickleBadge = PICKLE_LABELS[shipment.pickleCallStatus]
            const isBulkManual = shipment.loadingType === 'bulk_manual'
            const isLargeCbm = shipment.cbm != null && shipment.cbm >= 20

            return (
              <article
                key={shipment.id}
                data-testid={`trade-shipment-card-${shipment.blNumber ?? shipment.id}`}
                className="overflow-hidden rounded-lg border bg-background shadow-xs"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold">{shipment.title}</h2>
                    {shipment.blNumber && (
                      <span className="rounded border bg-background px-2 py-0.5 font-mono text-xs font-medium">
                        B/L {shipment.blNumber}
                      </span>
                    )}
                    {shipment.shipmentCode && (
                      <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-600">
                        {shipment.shipmentCode}
                      </span>
                    )}
                    {isBulkManual ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-orange-400 bg-orange-100 px-2.5 py-0.5 text-xs font-semibold text-orange-900">
                        <AlertTriangle className="size-3" />
                        무파레트 까대기
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                        파레트
                      </span>
                    )}
                    {isLargeCbm && (
                      <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800">
                        20CBM+ 경합배차 대상
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={syncingId === shipment.id}
                      onClick={() => void handleUnipassSync(shipment)}
                      className="inline-flex h-7 items-center gap-1 rounded border bg-background px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-60"
                    >
                      {syncingId === shipment.id ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <ShieldCheck className="size-3 text-sky-700" />
                      )}
                      유니패스 조회
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(shipment)}
                      className="inline-flex h-7 items-center gap-1 rounded border bg-background px-2.5 text-xs font-medium hover:bg-muted"
                    >
                      <Edit3 className="size-3" />
                      편집
                    </button>
                    {shipment.chinaOutboundShipmentId && (
                      <Link
                        href={`/purchasing/import-documents?shipment=${encodeURIComponent(shipment.chinaOutboundShipmentId)}`}
                        className="inline-flex h-7 items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2.5 text-xs font-medium text-teal-800 hover:bg-teal-100"
                      >
                        <FileSpreadsheet className="size-3" />
                        무역서류
                      </Link>
                    )}
                  </div>
                </div>

                {/* 4-Stage Pipeline Grid */}
                <div className="grid divide-y lg:grid-cols-4 lg:divide-x lg:divide-y-0">
                  {/* Stage 1: Cargo Specs */}
                  <div className="space-y-2 p-3.5 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-700">
                      <Box className="size-3.5 text-slate-500" />
                      <span>1. 화물 제원</span>
                    </div>
                    <dl className="grid grid-cols-3 gap-1.5 rounded-md bg-muted/40 p-2 text-center">
                      <div>
                        <dt className="text-[10px] text-muted-foreground">박스수</dt>
                        <dd className="font-semibold tabular-nums">
                          {shipment.cartonCount != null ? `${shipment.cartonCount.toLocaleString()} CTN` : '-'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] text-muted-foreground">부피</dt>
                        <dd className="font-semibold tabular-nums">
                          {shipment.cbm != null ? `${shipment.cbm} CBM` : '-'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] text-muted-foreground">총중량</dt>
                        <dd className="font-semibold tabular-nums">
                          {shipment.grossWeightKg != null
                            ? `${shipment.grossWeightKg.toLocaleString()} kg`
                            : '-'}
                        </dd>
                      </div>
                    </dl>
                    <div className="space-y-0.5 text-[11px] text-muted-foreground">
                      <p>
                        출항(ETD): <strong className="text-foreground">{shipment.departureDate ?? '-'}</strong>
                        {' · '}입고예정(ETA): <strong className="text-foreground">{shipment.expectedArrivalDate ?? '-'}</strong>
                      </p>
                      {(shipment.forwarderName || shipment.destinationPort) && (
                        <p>
                          {[shipment.forwarderName, shipment.originPort, shipment.destinationPort]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Stage 2: UNI-PASS Customs */}
                  <div className="space-y-2 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold text-slate-700">
                        <ShieldCheck className="size-3.5 text-sky-600" />
                        2. 유니패스 통관
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${customsBadge.className}`}>
                        {customsBadge.label}
                      </span>
                    </div>
                    <div className="space-y-1 text-[11px]">
                      <p className="text-muted-foreground">
                        수리 시각:{' '}
                        <strong className="tabular-nums text-foreground">
                          {formatKstDateTime(shipment.customsClearedAt)}
                        </strong>
                      </p>
                      {shipment.cargoMtNo && (
                        <p className="font-mono text-[11px] text-muted-foreground">
                          화물관리번호: <span className="text-foreground">{shipment.cargoMtNo}</span>
                        </p>
                      )}
                      {shipment.customsProgressSummary ? (
                        <p className="rounded bg-muted/40 p-1.5 text-foreground">
                          {shipment.customsProgressSummary}
                        </p>
                      ) : (
                        <p className="text-muted-foreground">통관 진행 내역 대기 중</p>
                      )}
                      {shipment.customsSyncedAt && (
                        <p className="text-[10px] text-muted-foreground">
                          최근 동기화 {formatKstDateTime(shipment.customsSyncedAt)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Stage 3: Freight24 Competitive Dispatch */}
                  <div className="space-y-2 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold text-slate-700">
                        <Truck className="size-3.5 text-amber-600" />
                        3. 화물24 경합 배차
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${dispatchBadge.className}`}>
                        {dispatchBadge.label}
                      </span>
                    </div>

                    {shipment.freight24OrderIds.length > 0 ? (
                      <ul className="space-y-1">
                        {shipment.freight24OrderIds.map((order) => {
                          const st = ORDER_STATUS_LABELS[order.status] ?? ORDER_STATUS_LABELS.registered
                          return (
                            <li
                              key={order.orderId}
                              className="rounded border bg-muted/20 px-2 py-1 text-[11px]"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <span className="font-mono font-medium">{order.orderId}</span>
                                <span className={`rounded border px-1.5 py-0.2 text-[10px] ${st.className}`}>
                                  {st.label}
                                </span>
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                                {order.tonnage && <span>{order.tonnage}</span>}
                                {order.vehicleType && <span>{order.vehicleType}</span>}
                                {order.fareKrw != null && (
                                  <span className="tabular-nums text-foreground">{formatKrw(order.fareKrw)}</span>
                                )}
                              </div>
                              {order.cancelReason && (
                                <p className="mt-0.5 text-[10px] text-amber-800">{order.cancelReason}</p>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">등록된 화물24 오더 없음</p>
                    )}

                    {(shipment.confirmedTonnage || shipment.confirmedVehicleType || shipment.vehicleNumber || shipment.driverName) && (
                      <div className="rounded bg-muted/40 p-1.5 text-[11px]">
                        <p className="font-medium text-foreground">
                          {[shipment.confirmedTonnage, shipment.confirmedVehicleType]
                            .filter(Boolean)
                            .join(' ')}
                        </p>
                        <p className="text-muted-foreground">
                          {[
                            shipment.vehicleNumber,
                            shipment.driverName,
                            shipment.driverPhoneMasked,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                    )}

                    {(shipment.initialFareKrw != null || shipment.agreedFareKrw != null) && (
                      <div className="flex flex-wrap items-center gap-1 rounded border border-emerald-200/70 bg-emerald-50/40 px-2 py-1 text-[11px]">
                        <span className="text-muted-foreground">시작 {formatKrw(shipment.initialFareKrw)}</span>
                        <ArrowRight className="size-3 text-muted-foreground" />
                        <strong className="tabular-nums text-emerald-900">
                          합의 {formatKrw(shipment.agreedFareKrw)}
                        </strong>
                        {shipment.fareDeltaKrw != null && shipment.fareDeltaKrw !== 0 && (
                          <span
                            className={`text-[10px] font-medium tabular-nums ${
                              shipment.fareDeltaKrw > 0 ? 'text-rose-700' : 'text-emerald-700'
                            }`}
                          >
                            ({shipment.fareDeltaKrw > 0 ? '+' : ''}
                            {shipment.fareDeltaKrw.toLocaleString('ko-KR')}원)
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Stage 4: Pickle Driver Call & ETA */}
                  <div className="space-y-2 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold text-slate-700">
                        <PhoneCall className="size-3.5 text-teal-600" />
                        4. 피클 기사 통화
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${pickleBadge.className}`}>
                        {pickleBadge.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {shipment.bulkManualConfirmed === true && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                          <CheckCircle2 className="size-3" />
                          까대기 수락 완료
                        </span>
                      )}
                      {shipment.bulkManualConfirmed === false && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-800">
                          <AlertTriangle className="size-3" />
                          까대기 거절 — 재배차 필요
                        </span>
                      )}
                      {shipment.bulkManualConfirmed === null && (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-500">
                          까대기 미확인
                        </span>
                      )}
                    </div>

                    <div className="space-y-1 rounded bg-muted/40 p-2 text-[11px]">
                      <p className="flex items-center gap-1">
                        <Clock className="size-3 shrink-0 text-slate-500" />
                        <span className="text-muted-foreground">{shipment.pickupLocation} 상차:</span>
                        <strong className="tabular-nums text-foreground">
                          {formatKstDateTime(shipment.pickupEta)}
                        </strong>
                      </p>
                      <p className="flex items-center gap-1">
                        <Clock className="size-3 shrink-0 text-teal-600" />
                        <span className="text-muted-foreground">{shipment.arrivalLocation} 도착:</span>
                        <strong className="tabular-nums text-foreground">
                          {formatKstDateTime(shipment.arrivalEta)}
                        </strong>
                      </p>
                    </div>

                    {shipment.callSummary ? (
                      <p className="whitespace-pre-wrap rounded border bg-background p-1.5 text-[11px] text-foreground">
                        {shipment.callSummary}
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">통화 요약 메모 없음</p>
                    )}
                    {shipment.pickleCalledAt && (
                      <p className="text-[10px] text-muted-foreground">
                        통화 시각 {formatKstDateTime(shipment.pickleCalledAt)}
                      </p>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      {editorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={draft.id ? '무역 항차 파이프라인 수정' : '신규 무역 항차 등록'}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border bg-background shadow-xl">
            <div className="flex items-center justify-between border-b px-5 py-3.5">
              <h2 className="text-base font-semibold">
                {draft.id ? '무역 항차 파이프라인 편집' : '신규 무역 항차(B/L) 등록'}
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="닫기"
                className="rounded p-1 hover:bg-muted"
              >
                <X className="size-4" />
              </button>
            </div>

            <form onSubmit={saveDraft} className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
              {/* Stage 1 */}
              <fieldset className="space-y-3 rounded-lg border p-3.5">
                <legend className="px-1 text-xs font-semibold text-slate-700">1. 선적 · 물량 · 적재방식</legend>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">항차명 *</span>
                    <input
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      placeholder="예: 2026-12-31 위해 수입항차"
                      className="h-9 w-full rounded border bg-background px-2.5 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">B/L 번호</span>
                    <input
                      value={draft.blNumber}
                      onChange={(e) => setDraft({ ...draft, blNumber: e.target.value })}
                      placeholder="예: WH261231001"
                      className="h-9 w-full rounded border bg-background px-2.5 font-mono text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">적재방식</span>
                    <select
                      value={draft.loadingType}
                      onChange={(e) => setDraft({ ...draft, loadingType: e.target.value as TradeLoadingType })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    >
                      <option value="bulk_manual">무파레트 까대기 (bulk_manual)</option>
                      <option value="pallet">파레트 (pallet)</option>
                    </select>
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-5">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">출항일(ETD)</span>
                    <input
                      type="date"
                      value={draft.departureDate}
                      onChange={(e) => setDraft({ ...draft, departureDate: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">입고예정일(ETA)</span>
                    <input
                      type="date"
                      value={draft.expectedArrivalDate}
                      onChange={(e) => setDraft({ ...draft, expectedArrivalDate: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">박스수 (CTN)</span>
                    <input
                      type="number"
                      min={0}
                      value={draft.cartonCount}
                      onChange={(e) => setDraft({ ...draft, cartonCount: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">부피 (CBM)</span>
                    <input
                      type="number"
                      step="0.001"
                      min={0}
                      value={draft.cbm}
                      onChange={(e) => setDraft({ ...draft, cbm: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">총중량 (kg)</span>
                    <input
                      type="number"
                      step="0.001"
                      min={0}
                      value={draft.grossWeightKg}
                      onChange={(e) => setDraft({ ...draft, grossWeightKg: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                </div>
              </fieldset>

              {/* Stage 2 */}
              <fieldset className="space-y-3 rounded-lg border p-3.5">
                <legend className="px-1 text-xs font-semibold text-sky-700">2. 유니패스 통관 상태</legend>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">통관 상태</span>
                    <select
                      value={draft.customsStatus}
                      onChange={(e) => setDraft({ ...draft, customsStatus: e.target.value as TradeCustomsStatus })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    >
                      <option value="pending">통관대기 (pending)</option>
                      <option value="in_clearance">통관진행중 (in_clearance)</option>
                      <option value="cleared">수입신고 수리 (cleared)</option>
                      <option value="hold">검사/보류 (hold)</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">수입신고 수리 시각 (KST)</span>
                    <input
                      type="datetime-local"
                      value={draft.customsClearedAt}
                      onChange={(e) => setDraft({ ...draft, customsClearedAt: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">화물관리번호</span>
                    <input
                      value={draft.cargoMtNo}
                      onChange={(e) => setDraft({ ...draft, cargoMtNo: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 font-mono text-sm"
                    />
                  </label>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium">통관 진행단계 요약 / 장치장명</span>
                  <input
                    value={draft.customsProgressSummary}
                    onChange={(e) => setDraft({ ...draft, customsProgressSummary: e.target.value })}
                    placeholder="예: 수입신고수리 · 인천 항동7가 보세창고"
                    className="h-9 w-full rounded border bg-background px-2.5 text-sm"
                  />
                </label>
              </fieldset>

              {/* Stage 3 */}
              <fieldset className="space-y-3 rounded-lg border p-3.5">
                <legend className="px-1 text-xs font-semibold text-amber-700">3. 화물24 경합 배차 및 운임</legend>
                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">배차 상태</span>
                    <select
                      value={draft.dispatchStatus}
                      onChange={(e) => setDraft({ ...draft, dispatchStatus: e.target.value as TradeDispatchStatus })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    >
                      <option value="none">미배차</option>
                      <option value="quoted">견적확인</option>
                      <option value="registered">배차중 (화물24 등록)</option>
                      <option value="assigned">배차확정</option>
                      <option value="driver_confirmed">기사확정</option>
                      <option value="cancelled">취소</option>
                      <option value="completed">운송완료</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">확정 톤수</span>
                    <input
                      value={draft.confirmedTonnage}
                      onChange={(e) => setDraft({ ...draft, confirmedTonnage: e.target.value })}
                      placeholder="예: 5톤 축"
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">확정 차종</span>
                    <input
                      value={draft.confirmedVehicleType}
                      onChange={(e) => setDraft({ ...draft, confirmedVehicleType: e.target.value })}
                      placeholder="예: 윙바디"
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">차량번호</span>
                    <input
                      value={draft.vehicleNumber}
                      onChange={(e) => setDraft({ ...draft, vehicleNumber: e.target.value })}
                      placeholder="예: 경기88바1234"
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">시작 운임 (원)</span>
                    <input
                      type="number"
                      min={0}
                      value={draft.initialFareKrw}
                      onChange={(e) => setDraft({ ...draft, initialFareKrw: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">최종 합의 운임 (원)</span>
                    <input
                      type="number"
                      min={0}
                      value={draft.agreedFareKrw}
                      onChange={(e) => setDraft({ ...draft, agreedFareKrw: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">차주/기사명</span>
                    <input
                      value={draft.driverName}
                      onChange={(e) => setDraft({ ...draft, driverName: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">기사 연락처 (자동 마스킹)</span>
                    <input
                      value={draft.driverPhone}
                      onChange={(e) => setDraft({ ...draft, driverPhone: e.target.value })}
                      placeholder="010-****-1234"
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                </div>

                {/* Competitive Freight24 Orders list */}
                <div className="space-y-2 rounded-md bg-muted/30 p-3">
                  <p className="text-xs font-medium">화물24 경합 오더 목록 (예: 5톤 1건 vs 2.5톤 2건)</p>
                  {draft.freight24OrderIds.length > 0 && (
                    <div className="space-y-1.5">
                      {draft.freight24OrderIds.map((order) => (
                        <div
                          key={order.orderId}
                          className="flex flex-wrap items-center gap-2 rounded border bg-background px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-mono font-semibold">{order.orderId}</span>
                          <span className="text-muted-foreground">
                            {[order.tonnage, order.vehicleType].filter(Boolean).join(' ') || '-'}
                          </span>
                          {order.fareKrw != null && (
                            <span className="tabular-nums">{formatKrw(order.fareKrw)}</span>
                          )}
                          <select
                            aria-label={`${order.orderId} 배차 상태`}
                            value={order.status}
                            onChange={(e) =>
                              updateDraftOrderStatus(order.orderId, e.target.value as Freight24OrderStatus)
                            }
                            className="ml-auto h-7 rounded border bg-background px-1.5 text-xs"
                          >
                            <option value="registered">배차대기</option>
                            <option value="adopted">선배차 채택</option>
                            <option value="assigned">배차확정</option>
                            <option value="cancelled_competing">경합 취소</option>
                            <option value="cancelled">취소</option>
                            <option value="completed">운송완료</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => removeDraftOrder(order.orderId)}
                            className="rounded p-1 text-red-600 hover:bg-red-50"
                            aria-label={`${order.orderId} 삭제`}
                          >
                            <X className="size-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="grid gap-2 sm:grid-cols-6">
                    <input
                      value={newOrderId}
                      onChange={(e) => setNewOrderId(e.target.value)}
                      placeholder="오더번호 (예: F24-1001)"
                      className="h-8 rounded border bg-background px-2 text-xs"
                    />
                    <input
                      value={newOrderTonnage}
                      onChange={(e) => setNewOrderTonnage(e.target.value)}
                      placeholder="톤수 (예: 5톤)"
                      className="h-8 rounded border bg-background px-2 text-xs"
                    />
                    <input
                      value={newOrderVehicleType}
                      onChange={(e) => setNewOrderVehicleType(e.target.value)}
                      placeholder="차종 (예: 윙바디)"
                      className="h-8 rounded border bg-background px-2 text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      value={newOrderFare}
                      onChange={(e) => setNewOrderFare(e.target.value)}
                      placeholder="운임 (원)"
                      className="h-8 rounded border bg-background px-2 text-xs"
                    />
                    <select
                      value={newOrderStatus}
                      onChange={(e) => setNewOrderStatus(e.target.value as Freight24OrderStatus)}
                      className="h-8 rounded border bg-background px-1.5 text-xs"
                    >
                      <option value="registered">배차대기</option>
                      <option value="adopted">선배차 채택</option>
                      <option value="cancelled_competing">경합 취소</option>
                      <option value="cancelled">취소</option>
                    </select>
                    <button
                      type="button"
                      onClick={addFreight24OrderToDraft}
                      className="h-8 rounded border border-amber-300 bg-amber-50 px-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
                    >
                      + 오더 추가
                    </button>
                  </div>
                  <input
                    value={newOrderCancelReason}
                    onChange={(e) => setNewOrderCancelReason(e.target.value)}
                    placeholder="경합 취소 사유 (선택, 예: 5톤 선배차 채택으로 경합 취소)"
                    className="h-8 w-full rounded border bg-background px-2 text-xs"
                  />
                </div>
              </fieldset>

              {/* Stage 4 */}
              <fieldset className="space-y-3 rounded-lg border p-3.5">
                <legend className="px-1 text-xs font-semibold text-teal-700">4. 피클 기사 통화 및 상하차 ETA</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">피클 통화 상태</span>
                    <select
                      value={draft.pickleCallStatus}
                      onChange={(e) =>
                        setDraft({ ...draft, pickleCallStatus: e.target.value as TradePickleCallStatus })
                      }
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    >
                      <option value="none">미통화</option>
                      <option value="pending">통화예정</option>
                      <option value="calling">통화중</option>
                      <option value="completed">통화완료</option>
                      <option value="no_answer">부재중</option>
                      <option value="declined">기사거절</option>
                      <option value="failed">통화실패</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">까대기 수락 여부</span>
                    <select
                      value={draft.bulkManualConfirmed}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          bulkManualConfirmed: e.target.value as '' | 'true' | 'false',
                        })
                      }
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    >
                      <option value="">미확인 / 해당없음</option>
                      <option value="true">까대기 수락 확인</option>
                      <option value="false">까대기 거절 — 재배차 필요</option>
                    </select>
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">상차지</span>
                    <input
                      value={draft.pickupLocation}
                      onChange={(e) => setDraft({ ...draft, pickupLocation: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">상차 예정시각 (KST)</span>
                    <input
                      type="datetime-local"
                      value={draft.pickupEta}
                      onChange={(e) => setDraft({ ...draft, pickupEta: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">도착지</span>
                    <input
                      value={draft.arrivalLocation}
                      onChange={(e) => setDraft({ ...draft, arrivalLocation: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">도착 예정시각 (KST)</span>
                    <input
                      type="datetime-local"
                      value={draft.arrivalEta}
                      onChange={(e) => setDraft({ ...draft, arrivalEta: e.target.value })}
                      className="h-9 w-full rounded border bg-background px-2 text-sm"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium">통화 요약 메모 (휴대폰 번호는 자동 마스킹 저장)</span>
                  <textarea
                    rows={2}
                    value={draft.callSummary}
                    onChange={(e) => setDraft({ ...draft, callSummary: e.target.value })}
                    placeholder="예: 5톤 축 윙바디 기사님 무파레트 까대기 수락 완료, 14:00 인천 항동7가 상차 후 17:30 광주 직동창고 도착 예정"
                    className="w-full rounded border bg-background p-2 text-sm"
                  />
                </label>
              </fieldset>

              <div className="flex justify-end gap-2 border-t pt-3">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="h-9 rounded-md border px-4 text-sm hover:bg-muted"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
                >
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  저장
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  )
}
