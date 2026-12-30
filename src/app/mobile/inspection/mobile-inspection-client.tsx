'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import {
  Camera,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Keyboard,
  Loader2,
  PackageCheck,
  RefreshCcw,
  ScanLine,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import {
  CLAIM_INSPECTION_FAULT_LABELS,
  CLAIM_INSPECTION_FAULT_PARTIES,
  CLAIM_INSPECTION_INVENTORY_ACTIONS,
  CLAIM_INSPECTION_INVENTORY_ACTION_LABELS,
  CLAIM_INSPECTION_VERDICTS,
  CLAIM_INSPECTION_VERDICT_LABELS,
  type ClaimInspectionFaultParty,
  type ClaimInspectionInventoryAction,
  type ClaimInspectionRecord,
  type ClaimInspectionVerdict,
} from '@/lib/cs/claim-inspection'
import {
  MAX_CLAIM_IMAGE_COUNT,
  validateAndNormalizeClaimImages,
} from '@/lib/orders/claim-attachments'

type ClaimType = 'cancel' | 'return' | 'exchange'
type ClaimStatus = 'requested' | 'processing' | 'completed' | 'rejected' | 'withdrawn'

interface OrderItem {
  id: string
  productName: string
  optionText: string | null
  quantity: number
  sku: string | null
}

interface LookupClaimSummary {
  id: string
  claimType: ClaimType
  claimStatus: ClaimStatus
  reason: string | null
  requestedAt: string
  inspection: ClaimInspectionRecord | null
}

interface InspectionOrder {
  id: string
  internalNo: string
  marketplaceId: string
  marketplaceOrderId: string
  status: string
  buyerName: string
  recipientName: string
  recipientPhone: string | null
  recipientPhone2: string | null
  orderedAt: string
  collectedAt: string | null
  logisticsMessage: string | null
  deliveryMessage: string | null
  items: OrderItem[]
  claims: LookupClaimSummary[]
  shipments: Array<{
    id: string
    trackingNumber: string
    carrierName: string
    uploadStatus: string
  }>
}

interface StandaloneClaim {
  id: string
  marketplaceId: string
  marketplaceClaimId: string
  marketplaceOrderId: string | null
  claimType: ClaimType
  claimStatus: ClaimStatus
  reason: string | null
  productName: string | null
  optionName: string | null
  buyerName: string | null
  requestedAt: string
  inspection: ClaimInspectionRecord | null
}

const CLAIM_TYPE_LABELS: Record<ClaimType, string> = {
  cancel: '취소',
  return: '반품',
  exchange: '교환',
}

const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  requested: '접수',
  processing: '진행중',
  completed: '완료',
  rejected: '반려',
  withdrawn: '철회',
}

function formatDateTime(value: string | null) {
  if (!value) return '-'
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Seoul',
  }).format(new Date(value))
}

export function MobileInspectionClient() {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const scanningRef = useRef(false)
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState<InspectionOrder | null>(null)
  const [standaloneClaim, setStandaloneClaim] = useState<StandaloneClaim | null>(null)
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null)
  const [verdict, setVerdict] = useState<ClaimInspectionVerdict>('good')
  const [faultParty, setFaultParty] = useState<ClaimInspectionFaultParty>('customer')
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [photoUrlInput, setPhotoUrlInput] = useState('')
  const [photoError, setPhotoError] = useState('')
  const [inventoryAction, setInventoryAction] =
    useState<ClaimInspectionInventoryAction>('no_inventory')
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraMessage, setCameraMessage] = useState('')
  const [message, setMessage] = useState('')
  const [isPending, startTransition] = useTransition()

  const activeClaim: {
    id: string
    orderId: string | null
    inspection: ClaimInspectionRecord | null
  } | null = standaloneClaim
    ? {
        id: standaloneClaim.id,
        orderId: null,
        inspection: standaloneClaim.inspection,
      }
    : order && selectedClaimId
      ? (() => {
          const found = order.claims.find((c) => c.id === selectedClaimId)
          return found
            ? { id: found.id, orderId: order.id, inspection: found.inspection }
            : null
        })()
      : null

  const isInventoryLocked = Boolean(activeClaim?.inspection?.inventoryReflectedAt)

  function applyInspectionToForm(
    inspection: ClaimInspectionRecord | null,
    hasLinkedOrder: boolean,
  ) {
    setVerdict(inspection?.verdict ?? 'good')
    setFaultParty(inspection?.faultParty ?? 'customer')
    setNote(inspection?.memo ?? '')
    setPhotos(inspection?.photos ?? [])
    setPhotoUrlInput('')
    setPhotoError('')
    setInventoryAction(
      hasLinkedOrder ? (inspection?.inventoryAction ?? 'no_inventory') : 'no_inventory',
    )
  }

  function stopCamera() {
    scanningRef.current = false
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraOpen(false)
  }

  useEffect(() => {
    return () => stopCamera()
  }, [])

  async function lookup(nextQuery = query) {
    const q = nextQuery.trim()
    if (!q) {
      setMessage('송장번호, 주문번호 또는 클레임번호를 입력하세요.')
      return
    }

    setMessage('')
    startTransition(async () => {
      const res = await fetch(`/api/mobile/inspection/lookup?q=${encodeURIComponent(q)}`)
      const body = (await res.json().catch(() => null)) as {
        error?: string
        order?: InspectionOrder | null
        standaloneClaim?: StandaloneClaim | null
      } | null
      if (!res.ok) {
        setOrder(null)
        setStandaloneClaim(null)
        setSelectedClaimId(null)
        setMessage(body?.error ?? '조회에 실패했습니다.')
        return
      }
      if (body?.order) {
        setOrder(body.order)
        setStandaloneClaim(null)
        const primaryClaim =
          body.order.claims.find((c) => c.claimType !== 'cancel') ?? body.order.claims[0] ?? null
        setSelectedClaimId(primaryClaim?.id ?? null)
        applyInspectionToForm(primaryClaim?.inspection ?? null, true)
        setMessage('주문을 찾았습니다.')
        return
      }
      if (body?.standaloneClaim) {
        setOrder(null)
        setStandaloneClaim(body.standaloneClaim)
        setSelectedClaimId(body.standaloneClaim.id)
        applyInspectionToForm(body.standaloneClaim.inspection ?? null, false)
        setMessage('원주문 미연동 클레임을 찾았습니다. 검수 결과를 바로 저장할 수 있습니다.')
        return
      }
      setOrder(null)
      setStandaloneClaim(null)
      setSelectedClaimId(null)
      setMessage('일치하는 주문 또는 클레임이 없습니다.')
    })
  }

  async function startCameraScan() {
    setCameraMessage('')
    if (!('BarcodeDetector' in window)) {
      setCameraMessage('이 기기는 브라우저 바코드 스캔을 지원하지 않습니다. 번호를 직접 입력해 주세요.')
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      streamRef.current = stream
      setCameraOpen(true)
      const video = videoRef.current
      if (!video) return
      video.srcObject = stream
      await video.play()

      const detector = new (window as unknown as {
        BarcodeDetector: new (options: { formats: string[] }) => {
          detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>
        }
      }).BarcodeDetector({
        formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'qr_code', 'itf'],
      })

      scanningRef.current = true
      const tick = async () => {
        if (!scanningRef.current || !videoRef.current) return
        try {
          const codes = await detector.detect(videoRef.current)
          const value = codes[0]?.rawValue?.trim()
          if (value) {
            setQuery(value)
            stopCamera()
            if ('vibrate' in navigator) navigator.vibrate(80)
            await lookup(value)
            return
          }
        } catch {
          setCameraMessage('스캔 중 오류가 발생했습니다. 번호 입력으로 진행해 주세요.')
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    } catch {
      setCameraMessage('카메라 권한을 허용해야 바코드 스캔을 사용할 수 있습니다.')
      stopCamera()
    }
  }

  function addPhotoUrl() {
    const raw = photoUrlInput.trim()
    if (!raw) return
    const check = validateAndNormalizeClaimImages([...photos, raw])
    if (!check.ok) {
      setPhotoError(check.error)
      return
    }
    setPhotos(check.urls)
    setPhotoUrlInput('')
    setPhotoError('')
  }

  function saveInspection() {
    if (!order && !standaloneClaim) return
    setPhotoError('')
    setMessage('')

    let effectivePhotos = [...photos]
    if (photoUrlInput.trim()) {
      const check = validateAndNormalizeClaimImages([...photos, photoUrlInput.trim()])
      if (!check.ok) {
        setPhotoError(check.error)
        return
      }
      effectivePhotos = check.urls
      setPhotos(check.urls)
      setPhotoUrlInput('')
    }

    startTransition(async () => {
      if (activeClaim) {
        const res = await fetch(`/api/claims/${activeClaim.id}/inspection`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            verdict,
            faultParty,
            memo: note,
            photos: effectivePhotos,
            inventoryAction: activeClaim.orderId ? inventoryAction : 'no_inventory',
            warehouseZone:
              activeClaim.orderId && inventoryAction !== 'no_inventory' ? '1창고' : null,
          }),
        })
        const body = (await res.json().catch(() => null)) as {
          error?: string
          claimStatus?: ClaimStatus
          inspection?: ClaimInspectionRecord
          inventoryReflectedNow?: boolean
          inventoryAlreadyReflected?: boolean
        } | null
        if (!res.ok || !body?.inspection) {
          setMessage(body?.error ?? '검수 저장에 실패했습니다.')
          return
        }
        if (standaloneClaim) {
          setStandaloneClaim({
            ...standaloneClaim,
            claimStatus: body.claimStatus ?? standaloneClaim.claimStatus,
            inspection: body.inspection,
          })
        } else if (order) {
          setOrder({
            ...order,
            claims: order.claims.map((c) =>
              c.id === activeClaim.id
                ? {
                    ...c,
                    claimStatus: body.claimStatus ?? c.claimStatus,
                    inspection: body.inspection!,
                  }
                : c,
            ),
          })
        }
        const suffix = body.inventoryReflectedNow
          ? ' (재고 반영 완료)'
          : body.inventoryAlreadyReflected
            ? ' (기존 재고 반영 유지 · 중복 방지됨)'
            : ''
        setMessage(`물류 상품검수 결과가 저장되었습니다.${suffix}`)
        if ('vibrate' in navigator) navigator.vibrate([60, 40, 60])
        return
      }

      // Fallback when an order has no claim yet: save lightweight text-only memo (never base64).
      if (order) {
        const summary = [
          '[모바일 물류 검수]',
          `판정: ${CLAIM_INSPECTION_VERDICT_LABELS[verdict]}`,
          `귀책: ${CLAIM_INSPECTION_FAULT_LABELS[faultParty]}`,
          note.trim() ? `메모: ${note.trim()}` : null,
          effectivePhotos.length > 0 ? `사진 URL:\n${effectivePhotos.join('\n')}` : null,
        ]
          .filter(Boolean)
          .join('\n')
        const res = await fetch(`/api/orders/${order.id}/memos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            memoType: 'mobile_return_inspection',
            content: summary,
            attachments: [],
          }),
        })
        const body = await res.json().catch(() => null)
        if (!res.ok) {
          setMessage(body?.error ?? '검수 메모 저장에 실패했습니다.')
          return
        }
        setMessage('클레임이 없는 주문이라 경량 주문 메모에 저장되었습니다.')
        if ('vibrate' in navigator) navigator.vibrate([60, 40, 60])
      }
    })
  }

  return (
    <main className="min-h-dvh bg-gray-950 text-white">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-gray-100 text-gray-950">
        <header className="sticky top-0 z-20 border-b border-gray-800 bg-gray-950 px-4 py-3 text-white">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-lg font-semibold">상품검수</h1>
              <p className="text-[11px] text-gray-400">PC 상품검수/CS · 클레임 관리와 실시간 공유</p>
            </div>
            <PackageCheck className="h-6 w-6 text-blue-300" />
          </div>
        </header>

        <section className="space-y-3 p-4">
          <div className="rounded-xl border bg-white p-3 shadow-sm">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <ScanLine className="h-4 w-4" />
              바코드 · 주문번호 · 클레임번호
            </div>
            <div className="flex gap-2">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void lookup()
                }}
                inputMode="text"
                placeholder="송장번호, 주문번호, 클레임번호"
                className="h-12 min-w-0 flex-1 rounded-lg border px-3 text-base outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => void lookup()}
                disabled={isPending}
                className="flex h-12 w-12 items-center justify-center rounded-lg bg-gray-950 text-white disabled:opacity-50"
                aria-label="조회"
              >
                {isPending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Search className="h-5 w-5" />}
              </button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void startCameraScan()}
                className="flex h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 text-sm font-semibold text-white"
              >
                <Camera className="h-4 w-4" />
                스캔
              </button>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="flex h-11 items-center justify-center gap-2 rounded-lg border bg-white text-sm font-semibold"
              >
                <Keyboard className="h-4 w-4" />
                직접입력
              </button>
            </div>
            {cameraMessage && <p className="mt-2 text-xs text-amber-700">{cameraMessage}</p>}
          </div>

          {cameraOpen && (
            <div className="overflow-hidden rounded-xl border bg-black">
              <div className="flex items-center justify-between px-3 py-2 text-white">
                <span className="text-sm font-medium">바코드를 화면 안에 맞춰주세요</span>
                <button type="button" onClick={stopCamera} className="rounded-full bg-white/10 p-1">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <video ref={videoRef} playsInline muted className="aspect-[3/4] w-full object-cover" />
            </div>
          )}

          {standaloneClaim && (
            <section className="rounded-xl border bg-white p-3 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs text-gray-500">
                    <span>{standaloneClaim.marketplaceId}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                      원주문 미연동
                    </span>
                  </div>
                  <div className="truncate font-mono text-sm font-semibold">
                    {standaloneClaim.marketplaceOrderId ?? standaloneClaim.marketplaceClaimId}
                  </div>
                  <div className="mt-1 text-xs text-gray-500">
                    {CLAIM_TYPE_LABELS[standaloneClaim.claimType]} ·{' '}
                    {CLAIM_STATUS_LABELS[standaloneClaim.claimStatus]} ·{' '}
                    {formatDateTime(standaloneClaim.requestedAt)}
                  </div>
                </div>
                {standaloneClaim.inspection?.status === 'done' && (
                  <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                    검수 완료
                  </span>
                )}
              </div>
              {standaloneClaim.productName && (
                <div className="mt-2 rounded-lg bg-gray-50 p-2 text-sm">
                  <div className="font-medium">{standaloneClaim.productName}</div>
                  {standaloneClaim.optionName && (
                    <div className="text-xs text-gray-500">{standaloneClaim.optionName}</div>
                  )}
                </div>
              )}
              {standaloneClaim.reason && (
                <div className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
                  {standaloneClaim.reason}
                </div>
              )}
            </section>
          )}

          {order && (
            <>
              <section className="rounded-xl border bg-white p-3 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-gray-500">{order.marketplaceId}</div>
                    <div className="truncate font-mono text-sm font-semibold">
                      {order.marketplaceOrderId}
                    </div>
                    <div className="mt-1 text-xs text-gray-500">
                      #{order.internalNo} · {formatDateTime(order.orderedAt)}
                    </div>
                  </div>
                  <span className="rounded-full bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">
                    {order.status}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <div className="rounded-lg bg-gray-50 p-2">
                    <div className="text-xs text-gray-500">구매자</div>
                    <div className="font-medium">{order.buyerName}</div>
                  </div>
                  <div className="rounded-lg bg-gray-50 p-2">
                    <div className="text-xs text-gray-500">수취인</div>
                    <div className="font-medium">{order.recipientName}</div>
                  </div>
                </div>
                {order.shipments.length > 0 && (
                  <div className="mt-3 rounded-lg bg-gray-50 p-2 text-xs">
                    <div className="font-semibold text-gray-600">송장</div>
                    {order.shipments.map((shipment) => (
                      <div key={shipment.id} className="mt-1 flex justify-between gap-2">
                        <span>{shipment.carrierName}</span>
                        <span className="font-mono">{shipment.trackingNumber}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-xl border bg-white p-3 shadow-sm">
                <div className="mb-2 text-sm font-semibold">상품</div>
                <div className="space-y-2">
                  {order.items.map((item) => (
                    <div key={item.id} className="rounded-lg border p-2">
                      <div className="text-sm font-medium">{item.productName}</div>
                      {item.optionText && (
                        <div className="mt-1 text-xs text-gray-500">{item.optionText}</div>
                      )}
                      <div className="mt-1 flex justify-between text-xs text-gray-500">
                        <span>{item.sku ?? '-'}</span>
                        <span>수량 {item.quantity}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {order.claims.length > 0 && (
                <section className="rounded-xl border bg-white p-3 shadow-sm">
                  <div className="mb-2 text-sm font-semibold">클레임 선택</div>
                  <div className="space-y-2">
                    {order.claims.map((claim) => {
                      const selected = claim.id === selectedClaimId
                      return (
                        <button
                          key={claim.id}
                          type="button"
                          onClick={() => {
                            setSelectedClaimId(claim.id)
                            applyInspectionToForm(claim.inspection, true)
                          }}
                          className={`w-full rounded-lg border p-2 text-left text-sm ${
                            selected
                              ? 'border-blue-600 bg-blue-50 text-blue-950'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                          }`}
                        >
                          <div className="flex items-center justify-between font-semibold">
                            <span>
                              {CLAIM_TYPE_LABELS[claim.claimType]} ·{' '}
                              {CLAIM_STATUS_LABELS[claim.claimStatus]}
                            </span>
                            {claim.inspection?.status === 'done' && (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] text-emerald-800">
                                검수 완료
                              </span>
                            )}
                          </div>
                          {claim.reason && <div className="mt-1 text-xs">{claim.reason}</div>}
                        </button>
                      )
                    })}
                  </div>
                </section>
              )}
            </>
          )}

          {(order || standaloneClaim) && (
            <>
              <section className="rounded-xl border bg-white p-3 shadow-sm">
                <div className="mb-2 text-sm font-semibold">검수 판정</div>
                <div className="grid grid-cols-2 gap-2">
                  {CLAIM_INSPECTION_VERDICTS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setVerdict(option)}
                      className={`h-11 rounded-lg border text-sm font-semibold ${
                        verdict === option
                          ? 'border-gray-950 bg-gray-950 text-white'
                          : 'bg-white text-gray-700'
                      }`}
                    >
                      {CLAIM_INSPECTION_VERDICT_LABELS[option]}
                    </button>
                  ))}
                </div>

                <div className="mb-2 mt-4 text-sm font-semibold">귀책 구분</div>
                <div className="grid grid-cols-3 gap-2">
                  {CLAIM_INSPECTION_FAULT_PARTIES.map((party) => (
                    <button
                      key={party}
                      type="button"
                      onClick={() => setFaultParty(party)}
                      className={`h-10 rounded-lg border text-xs font-semibold ${
                        faultParty === party
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'bg-white text-gray-700'
                      }`}
                    >
                      {CLAIM_INSPECTION_FAULT_LABELS[party]}
                    </button>
                  ))}
                </div>

                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={3}
                  placeholder="문제 위치, 구성품 누락, 재판매 가능 여부 등 검수 메모"
                  className="mt-3 w-full resize-none rounded-lg border px-3 py-2 text-sm outline-none focus:border-blue-500"
                />
              </section>

              <section className="rounded-xl border bg-white p-3 shadow-sm">
                <div className="mb-2 flex items-center justify-between">
                  <div className="text-sm font-semibold">검수 사진 URL</div>
                  <div className="text-xs text-gray-500">
                    {photos.length}/{MAX_CLAIM_IMAGE_COUNT}
                  </div>
                </div>
                <p className="mb-2 text-[11px] text-gray-500">
                  DB 보호를 위해 검증된 외부 http(s) 이미지 URL만 저장됩니다. (base64 차단)
                </p>
                <div className="flex gap-2">
                  <input
                    value={photoUrlInput}
                    onChange={(event) => {
                      setPhotoUrlInput(event.target.value)
                      if (photoError) setPhotoError('')
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        addPhotoUrl()
                      }
                    }}
                    placeholder="https://... 사진 URL 입력"
                    className="h-10 min-w-0 flex-1 rounded-lg border px-3 text-sm outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={addPhotoUrl}
                    disabled={!photoUrlInput.trim() || photos.length >= MAX_CLAIM_IMAGE_COUNT}
                    className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg border bg-gray-50 px-3 text-xs font-semibold text-gray-800 disabled:opacity-40"
                  >
                    <ImagePlus className="h-4 w-4" />
                    추가
                  </button>
                </div>
                {photoError && <p className="mt-1.5 text-xs text-red-600">{photoError}</p>}
                {photos.length > 0 && (
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {photos.map((url, idx) => (
                      <div key={url} className="overflow-hidden rounded-lg border bg-gray-50">
                        <a href={url} target="_blank" rel="noopener noreferrer" className="block">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={url}
                            alt={`검수 사진 ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            className="aspect-square w-full object-cover"
                          />
                        </a>
                        <div className="flex items-center justify-between px-1.5 py-1 text-[10px]">
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-blue-700"
                          >
                            원본
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={`검수 사진 ${idx + 1} 삭제`}
                            className="text-gray-400 hover:text-red-600"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {activeClaim && (
                <section className="rounded-xl border bg-white p-3 shadow-sm">
                  <div className="mb-2 flex items-center justify-between">
                    <div className="text-sm font-semibold">재고 처리</div>
                    {isInventoryLocked && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        <ShieldCheck className="h-3 w-3" />
                        재고 반영 완료(중복 방지됨)
                      </span>
                    )}
                  </div>
                  {isInventoryLocked ? (
                    <p className="text-xs text-emerald-800">
                      이미 재고가 반영되어 다시 저장해도 중복 재입고되지 않습니다.
                    </p>
                  ) : !activeClaim.orderId ? (
                    <p className="text-xs text-slate-600">
                      원주문 미연동 클레임은 재고 미반영으로 처리되며 검수 결과는 정상 저장됩니다.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-1.5">
                      {CLAIM_INSPECTION_INVENTORY_ACTIONS.map((action) => (
                        <button
                          key={action}
                          type="button"
                          onClick={() => setInventoryAction(action)}
                          className={`h-10 rounded-lg border px-3 text-left text-xs font-semibold ${
                            inventoryAction === action
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                              : 'bg-white text-gray-700'
                          }`}
                        >
                          {CLAIM_INSPECTION_INVENTORY_ACTION_LABELS[action]}
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </section>

        <div className="sticky bottom-0 mt-auto border-t bg-white p-3">
          {message && (
            <p className="mb-2 rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-700">{message}</p>
          )}
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <button
              type="button"
              onClick={saveInspection}
              disabled={(!order && !standaloneClaim) || isPending}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-gray-950 text-sm font-semibold text-white disabled:opacity-40"
            >
              {isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              검수 저장
            </button>
            <button
              type="button"
              onClick={() => {
                setOrder(null)
                setStandaloneClaim(null)
                setSelectedClaimId(null)
                setQuery('')
                setNote('')
                setPhotos([])
                setPhotoUrlInput('')
                setPhotoError('')
                setMessage('')
              }}
              className="flex h-12 w-12 items-center justify-center rounded-xl border bg-white"
              aria-label="초기화"
            >
              <RefreshCcw className="h-5 w-5" />
            </button>
          </div>
        </div>
      </div>
    </main>
  )
}
