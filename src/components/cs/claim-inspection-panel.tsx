'use client'

import { useEffect, useState, useTransition } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Lock,
  PackageCheck,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Truck,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  CLAIM_INSPECTION_FAULT_LABELS,
  CLAIM_INSPECTION_FAULT_PARTIES,
  CLAIM_INSPECTION_INVENTORY_ACTIONS,
  CLAIM_INSPECTION_INVENTORY_ACTION_LABELS,
  CLAIM_INSPECTION_VERDICTS,
  CLAIM_INSPECTION_VERDICT_LABELS,
  INSPECTION_REQUIRED_MESSAGE,
  type ClaimInspectionFaultParty,
  type ClaimInspectionInventoryAction,
  type ClaimInspectionRecord,
  type ClaimInspectionVerdict,
} from '@/lib/cs/claim-inspection'
import {
  MAX_CLAIM_IMAGE_COUNT,
  validateAndNormalizeClaimImages,
} from '@/lib/orders/claim-attachments'
import { CLAIM_STATUS_LABELS } from '@/lib/orders/claim-status'
import type { ClaimStatus } from '@/lib/orders/types'

interface ClaimInspectionPanelProps {
  claimId: string
  claimType: string
  claimStatus: string
  orderId: string | null
  initialInspection: ClaimInspectionRecord | null
  onInspectionSaved?: (result: {
    claimStatus: string
    inspection: ClaimInspectionRecord
  }) => void
  onStatusChanged?: (nextStatus: ClaimStatus) => void
  onDraftContextChange?: (context: {
    verdictLabel: string
    faultLabel: string
    memo: string
    photoCount: number
  }) => void
}

interface ReturnableItem {
  sku: string
  quantity: number
}

interface ReshipItemDraft {
  sku: string
  quantity: number
}

interface ProductSearchResult {
  id: string
  internalSku: string
  name: string
  optionName: string | null
  availableStock: number
}

function formatDateTimeKst(value: string | null | undefined) {
  if (!value) return '-'
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Seoul',
  }).format(new Date(value))
}

function InspectionPhotoThumb({
  url,
  index,
  onRemove,
}: {
  url: string
  index: number
  onRemove: () => void
}) {
  const [failed, setFailed] = useState(false)

  return (
    <div className="group relative flex flex-col overflow-hidden rounded border border-gray-200 bg-white">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={`검수 사진 ${index + 1} 원본 열기`}
        className="flex h-20 w-full items-center justify-center overflow-hidden bg-gray-50"
      >
        {failed ? (
          <span className="inline-flex items-center gap-1 px-2 text-[11px] font-medium text-blue-700">
            사진 {index + 1} 열기
            <ExternalLink className="h-3 w-3" />
          </span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt={`검수 사진 ${index + 1}`}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover transition-transform group-hover:scale-105"
          />
        )}
      </a>
      <div className="flex items-center justify-between border-t bg-white px-1.5 py-1 text-[10px] text-gray-500">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 truncate text-blue-700 hover:underline"
        >
          원본
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`검수 사진 ${index + 1} 삭제`}
          className="rounded p-0.5 text-gray-400 hover:bg-red-50 hover:text-red-600"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}

export function ClaimInspectionPanel({
  claimId,
  claimType,
  claimStatus,
  orderId,
  initialInspection,
  onInspectionSaved,
  onStatusChanged,
  onDraftContextChange,
}: ClaimInspectionPanelProps) {
  const [savedInspection, setSavedInspection] = useState<ClaimInspectionRecord | null>(
    initialInspection,
  )
  const [currentStatus, setCurrentStatus] = useState<string>(claimStatus)
  const [verdict, setVerdict] = useState<ClaimInspectionVerdict>(
    initialInspection?.verdict ?? 'good',
  )
  const [faultParty, setFaultParty] = useState<ClaimInspectionFaultParty>(
    initialInspection?.faultParty ?? 'customer',
  )
  const [memo, setMemo] = useState(initialInspection?.memo ?? '')
  const [photos, setPhotos] = useState<string[]>(initialInspection?.photos ?? [])
  const [photoUrlInput, setPhotoUrlInput] = useState('')
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [inventoryAction, setInventoryAction] = useState<ClaimInspectionInventoryAction>(
    orderId ? (initialInspection?.inventoryAction ?? 'no_inventory') : 'no_inventory',
  )
  const [returnableItems, setReturnableItems] = useState<ReturnableItem[]>([])
  const [warehouseZones, setWarehouseZones] = useState<string[]>([])
  const [warehouseZone, setWarehouseZone] = useState('1창고')
  const [availableQuantities, setAvailableQuantities] = useState<Record<string, number>>({})
  const [defectiveQuantities, setDefectiveQuantities] = useState<Record<string, number>>({})
  const [reshipEnabled, setReshipEnabled] = useState(false)
  const [reshipWarehouseZone, setReshipWarehouseZone] = useState('1창고')
  const [reshipTrackingNumber, setReshipTrackingNumber] = useState('')
  const [reshipItems, setReshipItems] = useState<ReshipItemDraft[]>([])
  const [reshipSkuInput, setReshipSkuInput] = useState('')
  const [reshipQtyInput, setReshipQtyInput] = useState('1')
  const [skuSearchQuery, setSkuSearchQuery] = useState('')
  const [skuSearchResults, setSkuSearchResults] = useState<ProductSearchResult[]>([])
  const [skuSearching, setSkuSearching] = useState(false)
  const [reshipError, setReshipError] = useState<string | null>(null)
  const [loadedClaimId, setLoadedClaimId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  )
  const [isPending, startTransition] = useTransition()
  const loadingContext = loadedClaimId !== claimId

  const isInventoryLocked = Boolean(savedInspection?.inventoryReflectedAt)
  const isReshipLocked = Boolean(savedInspection?.reshipDeduction?.deductedAt)
  const isInspectionDone = savedInspection?.status === 'done'
  const requiresInspection = claimType === 'return' || claimType === 'exchange'
  const isCompleteBlocked = requiresInspection && !isInspectionDone

  useEffect(() => {
    onDraftContextChange?.({
      verdictLabel: CLAIM_INSPECTION_VERDICT_LABELS[verdict],
      faultLabel: CLAIM_INSPECTION_FAULT_LABELS[faultParty],
      memo,
      photoCount: photos.length,
    })
  }, [verdict, faultParty, memo, photos.length, onDraftContextChange])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/claims/${claimId}/inspection`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null
        return (await res.json()) as {
          claimStatus?: string
          inspection?: ClaimInspectionRecord | null
          returnableItems?: ReturnableItem[]
          warehouseZones?: string[]
        }
      })
      .then((data) => {
        if (cancelled || !data) return
        if (data.claimStatus) setCurrentStatus(data.claimStatus)
        if (data.inspection) {
          setSavedInspection(data.inspection)
          setVerdict(data.inspection.verdict)
          setFaultParty(data.inspection.faultParty)
          setMemo(data.inspection.memo)
          setPhotos(data.inspection.photos)
          setInventoryAction(orderId ? data.inspection.inventoryAction : 'no_inventory')
        }
        const items = data.returnableItems ?? []
        const zones = data.warehouseZones ?? []
        const defaultZone = zones.includes('1창고') ? '1창고' : (zones[0] ?? '1창고')
        const normalizedZones = zones.includes('1창고')
          ? ['1창고', ...zones.filter((zone) => zone !== '1창고')]
          : ['1창고', ...zones]
        setReturnableItems(items)
        setWarehouseZones(normalizedZones)
        setWarehouseZone(defaultZone)
        setReshipWarehouseZone(defaultZone)
        setAvailableQuantities(Object.fromEntries(items.map((item) => [item.sku, item.quantity])))
        setDefectiveQuantities(Object.fromEntries(items.map((item) => [item.sku, 0])))
        setReshipItems((prev) => (prev.length > 0 ? prev : items.map((item) => ({ sku: item.sku, quantity: item.quantity }))))
      })
      .catch(() => {
        // Keep SSR initialInspection if client refresh fails transiently.
      })
      .finally(() => {
        if (!cancelled) setLoadedClaimId(claimId)
      })

    return () => {
      cancelled = true
    }
  }, [claimId, orderId])

  function handleInventoryActionChange(nextAction: ClaimInspectionInventoryAction) {
    if (!orderId || isInventoryLocked) return
    setInventoryAction(nextAction)
    if (nextAction === 'restock_usable') {
      setAvailableQuantities(
        Object.fromEntries(returnableItems.map((item) => [item.sku, item.quantity])),
      )
      setDefectiveQuantities(Object.fromEntries(returnableItems.map((item) => [item.sku, 0])))
    } else if (nextAction === 'restock_defective') {
      setAvailableQuantities(Object.fromEntries(returnableItems.map((item) => [item.sku, 0])))
      setDefectiveQuantities(
        Object.fromEntries(returnableItems.map((item) => [item.sku, item.quantity])),
      )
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
    setPhotoError(null)
  }

  function removePhoto(index: number) {
    setPhotos((prev) => prev.filter((_, idx) => idx !== index))
    setPhotoError(null)
  }

  function addReshipItem(skuRaw: string, qtyRaw: number) {
    const sku = skuRaw.trim()
    const quantity = Math.floor(qtyRaw)
    if (!sku) {
      setReshipError('차감할 SKU를 입력해주세요.')
      return
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      setReshipError('차감 수량은 1 이상의 정수로 입력해주세요.')
      return
    }
    setReshipError(null)
    setReshipItems((prev) => {
      const existingIndex = prev.findIndex((item) => item.sku === sku)
      if (existingIndex >= 0) {
        return prev.map((item, idx) =>
          idx === existingIndex ? { ...item, quantity: item.quantity + quantity } : item,
        )
      }
      return [...prev, { sku, quantity }]
    })
  }

  function updateReshipItemQuantity(sku: string, nextQuantity: number) {
    const safeQuantity = Number.isFinite(nextQuantity) ? Math.max(1, Math.floor(nextQuantity)) : 1
    setReshipItems((prev) =>
      prev.map((item) => (item.sku === sku ? { ...item, quantity: safeQuantity } : item)),
    )
  }

  function removeReshipItem(sku: string) {
    setReshipItems((prev) => prev.filter((item) => item.sku !== sku))
  }

  async function handleSkuSearch() {
    const q = skuSearchQuery.trim()
    if (!q) {
      setSkuSearchResults([])
      return
    }
    setSkuSearching(true)
    setReshipError(null)
    try {
      const res = await fetch(`/api/products/search?q=${encodeURIComponent(q)}&mode=option`, {
        cache: 'no-store',
      })
      if (!res.ok) {
        setSkuSearchResults([])
        return
      }
      const data = (await res.json()) as { results?: ProductSearchResult[] }
      setSkuSearchResults(Array.isArray(data.results) ? data.results.slice(0, 10) : [])
    } catch {
      setSkuSearchResults([])
    } finally {
      setSkuSearching(false)
    }
  }

  function saveInspection() {
    setPhotoError(null)
    setReshipError(null)
    setMessage(null)

    const effectivePhotos = [...photos]
    if (photoUrlInput.trim()) {
      const check = validateAndNormalizeClaimImages([...photos, photoUrlInput.trim()])
      if (!check.ok) {
        setPhotoError(check.error)
        return
      }
      effectivePhotos.splice(0, effectivePhotos.length, ...check.urls)
      setPhotos(check.urls)
      setPhotoUrlInput('')
    }

    const shouldSendReshipDeduction = !isReshipLocked && reshipEnabled
    const effectiveReshipItems = reshipItems
      .map((item) => ({ sku: item.sku.trim(), quantity: Math.floor(Number(item.quantity)) }))
      .filter((item) => item.sku && Number.isInteger(item.quantity) && item.quantity > 0)

    if (shouldSendReshipDeduction && effectiveReshipItems.length === 0) {
      setReshipError('직접 재발송 출고 차감할 SKU와 1 이상의 수량을 추가해주세요.')
      return
    }

    const effectiveAction: ClaimInspectionInventoryAction =
      !orderId ? 'no_inventory' : isInventoryLocked ? savedInspection!.inventoryAction : inventoryAction

    const shouldSendQuantities =
      Boolean(orderId)
      && !isInventoryLocked
      && (effectiveAction === 'restock_usable' || effectiveAction === 'restock_defective')

    startTransition(async () => {
      try {
        const res = await fetch(`/api/claims/${claimId}/inspection`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            verdict,
            faultParty,
            memo,
            photos: effectivePhotos,
            inventoryAction: effectiveAction,
            warehouseZone: shouldSendQuantities ? warehouseZone : null,
            quantities: shouldSendQuantities
              ? returnableItems.map((item) => ({
                  sku: item.sku,
                  warehouseZone,
                  availableQuantity: Number(availableQuantities[item.sku] ?? 0),
                  defectiveQuantity: Number(defectiveQuantities[item.sku] ?? 0),
                }))
              : [],
            reshipDeduction: shouldSendReshipDeduction
              ? {
                  enabled: true,
                  warehouseZone: reshipWarehouseZone || '1창고',
                  trackingNumber: reshipTrackingNumber.trim() || null,
                  items: effectiveReshipItems,
                }
              : null,
          }),
        })
        const data = (await res.json().catch(() => null)) as {
          success?: boolean
          error?: string
          claimStatus?: string
          inspection?: ClaimInspectionRecord
          inventoryReflectedNow?: boolean
          inventoryAlreadyReflected?: boolean
          reshipDeductedNow?: boolean
          reshipAlreadyDeducted?: boolean
          orderlessNotice?: string | null
        } | null

        if (!res.ok || !data?.inspection) {
          setMessage({ tone: 'error', text: data?.error ?? '검수 결과 저장에 실패했습니다.' })
          return
        }

        setSavedInspection(data.inspection)
        if (data.claimStatus) setCurrentStatus(data.claimStatus)
        setPhotos(data.inspection.photos)
        setInventoryAction(data.inspection.inventoryAction)
        if (data.inspection.reshipDeduction?.deductedAt) {
          setReshipEnabled(false)
        }

        const notes = ['물류 상품검수 결과가 저장되었습니다.']
        if (data.inventoryReflectedNow) {
          notes.push('선택한 창고 재고가 반영되었습니다.')
        } else if (data.inventoryAlreadyReflected) {
          notes.push('기존 재고 반영 이력이 유지되어 중복 재입고가 방지되었습니다.')
        } else if (data.orderlessNotice) {
          notes.push(data.orderlessNotice)
        }
        if (data.reshipDeductedNow) {
          notes.push('직접 재발송 출고 재고가 1회 차감되었습니다.')
        } else if (data.reshipAlreadyDeducted) {
          notes.push('기존 재발송 출고 차감 이력이 유지되어 중복 차감이 방지되었습니다.')
        }
        setMessage({ tone: 'success', text: notes.join(' ') })
        onInspectionSaved?.({
          claimStatus: data.claimStatus ?? currentStatus,
          inspection: data.inspection,
        })
      } catch {
        setMessage({ tone: 'error', text: '검수 저장 중 네트워크 오류가 발생했습니다.' })
      }
    })
  }

  function changeClaimStatus(nextStatus: ClaimStatus) {
    if (nextStatus === 'completed' && isCompleteBlocked) {
      setMessage({ tone: 'error', text: INSPECTION_REQUIRED_MESSAGE })
      return
    }
    setMessage(null)
    startTransition(async () => {
      try {
        const res = await fetch(`/api/claims/${claimId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ claimStatus: nextStatus }),
        })
        const data = (await res.json().catch(() => null)) as {
          success?: boolean
          error?: string
        } | null
        if (!res.ok) {
          setMessage({ tone: 'error', text: data?.error ?? '상태 변경에 실패했습니다.' })
          return
        }
        setCurrentStatus(nextStatus)
        setMessage({
          tone: 'success',
          text: `클레임 상태를 '${CLAIM_STATUS_LABELS[nextStatus]}'(으)로 변경했습니다.`,
        })
        onStatusChanged?.(nextStatus)
      } catch {
        setMessage({ tone: 'error', text: '상태 변경 중 네트워크 오류가 발생했습니다.' })
      }
    })
  }

  return (
    <section className="space-y-3 rounded border bg-gray-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-gray-950">
          <PackageCheck className="h-4 w-4 text-blue-700" />
          물류 상품검수
        </div>
        {isInspectionDone ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
            <CheckCircle2 className="h-3 w-3" />
            검수 완료 {savedInspection?.inspectedAt ? `· ${formatDateTimeKst(savedInspection.inspectedAt)}` : ''}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
            <AlertCircle className="h-3 w-3" />
            검수 대기
          </span>
        )}
      </div>

      {/* 1. 검수 판정 + 2. 귀책 구분 */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor={`verdict-${claimId}`} className="block text-xs font-medium text-gray-600">
            검수 판정
          </label>
          <select
            id={`verdict-${claimId}`}
            aria-label="검수 판정"
            value={verdict}
            onChange={(e) => setVerdict(e.target.value as ClaimInspectionVerdict)}
            disabled={isPending}
            className="mt-1 h-8 w-full rounded border bg-white px-2 text-xs text-gray-900"
          >
            {CLAIM_INSPECTION_VERDICTS.map((key) => (
              <option key={key} value={key}>
                {CLAIM_INSPECTION_VERDICT_LABELS[key]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`fault-${claimId}`} className="block text-xs font-medium text-gray-600">
            귀책 구분
          </label>
          <select
            id={`fault-${claimId}`}
            aria-label="귀책 구분"
            value={faultParty}
            onChange={(e) => setFaultParty(e.target.value as ClaimInspectionFaultParty)}
            disabled={isPending}
            className="mt-1 h-8 w-full rounded border bg-white px-2 text-xs text-gray-900"
          >
            {CLAIM_INSPECTION_FAULT_PARTIES.map((key) => (
              <option key={key} value={key}>
                {CLAIM_INSPECTION_FAULT_LABELS[key]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 3. 검수 메모 */}
      <div>
        <label htmlFor={`memo-${claimId}`} className="block text-xs font-medium text-gray-600">
          검수 메모
        </label>
        <textarea
          id={`memo-${claimId}`}
          aria-label="검수 메모"
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          disabled={isPending}
          rows={3}
          placeholder="실물 상태, 파손/오염 위치, 구성품 누락 여부, 재판매 가능 여부 등을 입력하세요."
          className="mt-1 w-full resize-y rounded border bg-white px-2 py-1.5 text-xs text-gray-900 outline-none focus:border-blue-500"
        />
      </div>

      {/* 4. 검수 사진 URL (http/https only) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor={`photo-url-${claimId}`} className="text-xs font-medium text-gray-600">
            검수 사진 URL ({photos.length}/{MAX_CLAIM_IMAGE_COUNT})
          </label>
          <span className="text-[10px] text-gray-400">http(s) 외부 URL만 허용</span>
        </div>
        <div className="flex gap-1.5">
          <Input
            id={`photo-url-${claimId}`}
            value={photoUrlInput}
            onChange={(e) => {
              setPhotoUrlInput(e.target.value)
              if (photoError) setPhotoError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addPhotoUrl()
              }
            }}
            placeholder="https://... 검수 사진 URL 입력"
            disabled={isPending || photos.length >= MAX_CLAIM_IMAGE_COUNT}
            className="h-8 bg-white text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addPhotoUrl}
            disabled={isPending || !photoUrlInput.trim() || photos.length >= MAX_CLAIM_IMAGE_COUNT}
            className="h-8 shrink-0 px-2.5 text-xs"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            추가
          </Button>
        </div>
        {photoError && <p className="text-[11px] font-medium text-red-600">{photoError}</p>}
        {photos.length > 0 && (
          <div className="grid grid-cols-3 gap-2 pt-1">
            {photos.map((url, idx) => (
              <InspectionPhotoThumb
                key={url}
                url={url}
                index={idx}
                onRemove={() => removePhoto(idx)}
              />
            ))}
          </div>
        )}
      </div>

      {/* 5. 재고 처리 선택 (멱등 가드 + 원주문 미연동 안내) */}
      <div className="space-y-2 rounded border border-gray-200 bg-white p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-gray-800">재고 처리</span>
          {isInventoryLocked && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
              <ShieldCheck className="h-3 w-3" />
              재고 반영 완료(중복 방지됨)
            </span>
          )}
        </div>

        {isInventoryLocked && savedInspection?.inventoryReflectionSummary ? (
          <div className="rounded bg-emerald-50/70 px-2 py-1.5 text-[11px] text-emerald-900">
            <div>
              반영 방식: <strong>{CLAIM_INSPECTION_INVENTORY_ACTION_LABELS[savedInspection.inventoryReflectionSummary.action]}</strong>
              {savedInspection.inventoryReflectionSummary.warehouseZone
                ? ` (${savedInspection.inventoryReflectionSummary.warehouseZone})`
                : ''}
            </div>
            <div className="mt-0.5">
              가용 +{savedInspection.inventoryReflectionSummary.totalAvailableQuantity}개 / 불용 +
              {savedInspection.inventoryReflectionSummary.totalDefectiveQuantity}개 ·{' '}
              {formatDateTimeKst(savedInspection.inventoryReflectedAt)}
            </div>
            <div className="mt-0.5 text-[10px] text-emerald-700">
              검수 판정·메모·사진을 다시 수정 저장해도 재고는 중복 증가하지 않습니다.
            </div>
          </div>
        ) : !orderId ? (
          <div className="rounded bg-slate-50 px-2 py-1.5 text-[11px] text-slate-700">
            원주문 미연동 클레임은 <strong>재고 미반영</strong>으로 기본 처리되며, 물류 검수 결과 저장은 정상 완료됩니다.
          </div>
        ) : (
          <>
            <select
              aria-label="재고 처리 선택"
              value={inventoryAction}
              onChange={(e) =>
                handleInventoryActionChange(e.target.value as ClaimInspectionInventoryAction)
              }
              disabled={isPending}
              className="h-8 w-full rounded border bg-white px-2 text-xs text-gray-900"
            >
              {CLAIM_INSPECTION_INVENTORY_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {CLAIM_INSPECTION_INVENTORY_ACTION_LABELS[action]}
                </option>
              ))}
            </select>

            {(inventoryAction === 'restock_usable' || inventoryAction === 'restock_defective') && (
              <div className="space-y-2 border-t pt-2">
                <label className="block text-[11px] font-medium text-gray-600">
                  입고 창고
                  <select
                    aria-label="입고 창고"
                    value={warehouseZone}
                    onChange={(e) => setWarehouseZone(e.target.value)}
                    disabled={isPending || loadingContext}
                    className="mt-1 h-7 w-full rounded border bg-white px-2 text-xs text-gray-900"
                  >
                    {warehouseZones.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone}
                      </option>
                    ))}
                  </select>
                </label>

                {loadingContext ? (
                  <p className="text-[11px] text-gray-500">출고 상품(SKU)을 불러오는 중...</p>
                ) : returnableItems.length === 0 ? (
                  <p className="text-[11px] text-amber-700">
                    매핑된 SKU가 없어 재고 반영이 불가능합니다. 재고 미반영으로 저장하거나 주문 매핑을 확인하세요.
                  </p>
                ) : (
                  <div className="max-h-36 space-y-1.5 overflow-y-auto">
                    {returnableItems.map((item) => (
                      <div
                        key={item.sku}
                        className="grid grid-cols-[1fr_64px_64px] items-end gap-1.5 rounded border bg-gray-50 p-1.5"
                      >
                        <div className="min-w-0">
                          <div data-no-translate className="truncate font-mono text-[11px] text-gray-900">
                            {item.sku}
                          </div>
                          <div className="text-[10px] text-gray-500">최대 {item.quantity}개</div>
                        </div>
                        <label className="text-[10px] font-medium text-emerald-700">
                          가용
                          <input
                            type="number"
                            min={0}
                            max={item.quantity}
                            value={availableQuantities[item.sku] ?? 0}
                            onChange={(e) =>
                              setAvailableQuantities((prev) => ({
                                ...prev,
                                [item.sku]: Math.max(0, Number(e.target.value)),
                              }))
                            }
                            className="mt-0.5 h-7 w-full rounded border bg-white px-1.5 text-right text-xs text-gray-900"
                          />
                        </label>
                        <label className="text-[10px] font-medium text-rose-700">
                          불용
                          <input
                            type="number"
                            min={0}
                            max={item.quantity}
                            value={defectiveQuantities[item.sku] ?? 0}
                            onChange={(e) =>
                              setDefectiveQuantities((prev) => ({
                                ...prev,
                                [item.sku]: Math.max(0, Number(e.target.value)),
                              }))
                            }
                            className="mt-0.5 h-7 w-full rounded border bg-white px-1.5 text-right text-xs text-gray-900"
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 6. 직접 재발송 출고 차감 (사방넷 미경유, 교환·무상 재발송 1회 멱등 가드) */}
      {requiresInspection && (
        <div className="space-y-2 rounded border border-indigo-200 bg-white p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-950">
              <Truck className="h-3.5 w-3.5 text-indigo-600" />
              직접 재발송 출고 차감 (사방넷 미경유)
            </span>
            {isReshipLocked && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                <ShieldCheck className="h-3 w-3" />
                재발송 출고 차감 완료(1회 제한·중복 방지됨)
              </span>
            )}
          </div>

          {isReshipLocked && savedInspection?.reshipDeduction ? (
            <div className="rounded bg-indigo-50/70 px-2 py-1.5 text-[11px] text-indigo-950">
              <div>
                출고 창고: <strong>{savedInspection.reshipDeduction.warehouseName}</strong>
                {' · '}
                {formatDateTimeKst(savedInspection.reshipDeduction.deductedAt)}
              </div>
              <div className="mt-0.5 space-y-0.5">
                {savedInspection.reshipDeduction.items.map((item) => (
                  <div key={item.sku} className="font-mono text-[11px]">
                    <span data-no-translate>{item.sku}</span> -{item.quantity}개
                  </div>
                ))}
              </div>
              {savedInspection.reshipDeduction.trackingNumber && (
                <div className="mt-0.5 text-[11px]">
                  재발송 송장번호:{' '}
                  <span data-no-translate className="font-mono font-medium">
                    {savedInspection.reshipDeduction.trackingNumber}
                  </span>
                </div>
              )}
              <div className="mt-0.5 text-[10px] text-indigo-700">
                검수 판정·메모·사진을 다시 수정 저장해도 재발송 출고 재고는 중복 차감되지 않습니다.
              </div>
            </div>
          ) : (
            <>
              <label className="flex cursor-pointer items-start gap-2 text-xs text-gray-800">
                <input
                  type="checkbox"
                  aria-label="직접 재발송 출고 차감 적용"
                  checked={reshipEnabled}
                  onChange={(e) => {
                    setReshipEnabled(e.target.checked)
                    setReshipError(null)
                  }}
                  disabled={isPending}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300 accent-indigo-600"
                />
                <span>
                  사방넷을 거치지 않고 직접 송장을 발번해 출고한 교환·무상 재발송 건의 재고를 1회 차감합니다.
                </span>
              </label>

              {reshipEnabled && (
                <div className="space-y-2 border-t pt-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="block text-[11px] font-medium text-gray-600">
                      출고 창고
                      <select
                        aria-label="재발송 출고 창고"
                        value={reshipWarehouseZone}
                        onChange={(e) => setReshipWarehouseZone(e.target.value)}
                        disabled={isPending}
                        className="mt-1 h-7 w-full rounded border bg-white px-2 text-xs text-gray-900"
                      >
                        {(warehouseZones.length > 0 ? warehouseZones : ['1창고']).map((zone) => (
                          <option key={zone} value={zone}>
                            {zone}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block text-[11px] font-medium text-gray-600">
                      재발송 송장번호 (선택)
                      <input
                        type="text"
                        aria-label="재발송 송장번호"
                        value={reshipTrackingNumber}
                        onChange={(e) => setReshipTrackingNumber(e.target.value)}
                        disabled={isPending}
                        placeholder="사방넷 이중 차감 대조용"
                        className="mt-1 h-7 w-full rounded border bg-white px-2 text-xs text-gray-900"
                      />
                    </label>
                  </div>

                  {/* SKU 검색 (원주문 미연동 또는 타 옵션 교환 시) */}
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-gray-600">
                      품목(SKU) 검색 추가
                    </div>
                    <div className="flex gap-1">
                      <Input
                        value={skuSearchQuery}
                        onChange={(e) => setSkuSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void handleSkuSearch()
                          }
                        }}
                        placeholder="상품명 또는 SKU 검색"
                        disabled={isPending || skuSearching}
                        className="h-7 bg-white text-xs"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleSkuSearch()}
                        disabled={isPending || skuSearching || !skuSearchQuery.trim()}
                        className="h-7 shrink-0 px-2 text-xs"
                      >
                        <Search className="h-3 w-3" />
                        검색
                      </Button>
                    </div>
                    {skuSearchResults.length > 0 && (
                      <div className="max-h-28 space-y-1 overflow-y-auto rounded border bg-gray-50 p-1">
                        {skuSearchResults.map((result) => (
                          <button
                            key={`${result.id}-${result.internalSku}`}
                            type="button"
                            onClick={() => {
                              addReshipItem(result.internalSku, 1)
                              setSkuSearchResults([])
                              setSkuSearchQuery('')
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-[11px] hover:bg-indigo-50"
                          >
                            <span className="min-w-0 truncate">
                              <span data-no-translate className="font-mono font-medium text-gray-900">
                                {result.internalSku}
                              </span>
                              {' · '}
                              <span data-no-translate className="text-gray-700">{result.name}</span>
                              {result.optionName ? (
                                <span data-no-translate className="text-gray-500"> ({result.optionName})</span>
                              ) : null}
                            </span>
                            <span className="shrink-0 text-[10px] text-gray-500">
                              재고 {result.availableStock}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* SKU 직접 입력 */}
                  <div className="grid grid-cols-[1fr_64px_auto] items-end gap-1.5">
                    <label className="text-[11px] font-medium text-gray-600">
                      SKU 직접 입력
                      <input
                        type="text"
                        aria-label="재발송 SKU 입력"
                        value={reshipSkuInput}
                        onChange={(e) => setReshipSkuInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            addReshipItem(reshipSkuInput, Number(reshipQtyInput))
                            setReshipSkuInput('')
                            setReshipQtyInput('1')
                          }
                        }}
                        disabled={isPending}
                        placeholder="예: 112226-0001"
                        className="mt-0.5 h-7 w-full rounded border bg-white px-2 font-mono text-xs text-gray-900"
                      />
                    </label>
                    <label className="text-[11px] font-medium text-gray-600">
                      수량
                      <input
                        type="number"
                        aria-label="재발송 추가 수량"
                        min={1}
                        value={reshipQtyInput}
                        onChange={(e) => setReshipQtyInput(e.target.value)}
                        disabled={isPending}
                        className="mt-0.5 h-7 w-full rounded border bg-white px-1.5 text-right text-xs text-gray-900"
                      />
                    </label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        addReshipItem(reshipSkuInput, Number(reshipQtyInput))
                        setReshipSkuInput('')
                        setReshipQtyInput('1')
                      }}
                      disabled={isPending || !reshipSkuInput.trim()}
                      className="h-7 px-2 text-xs"
                    >
                      <Plus className="h-3 w-3" />
                      추가
                    </Button>
                  </div>

                  {/* 선택된 차감 품목 리스트 */}
                  {reshipItems.length === 0 ? (
                    <p className="text-[11px] text-amber-700">
                      차감할 품목(SKU)을 검색하거나 직접 입력해주세요.
                    </p>
                  ) : (
                    <div className="max-h-36 space-y-1.5 overflow-y-auto">
                      {reshipItems.map((item) => (
                        <div
                          key={item.sku}
                          className="grid grid-cols-[1fr_64px_auto] items-center gap-1.5 rounded border bg-indigo-50/40 p-1.5"
                        >
                          <div data-no-translate className="truncate font-mono text-[11px] font-medium text-gray-900">
                            {item.sku}
                          </div>
                          <input
                            type="number"
                            aria-label={`${item.sku} 재발송 수량`}
                            min={1}
                            value={item.quantity}
                            onChange={(e) => updateReshipItemQuantity(item.sku, Number(e.target.value))}
                            disabled={isPending}
                            className="h-7 w-full rounded border bg-white px-1.5 text-right text-xs text-gray-900"
                          />
                          <button
                            type="button"
                            onClick={() => removeReshipItem(item.sku)}
                            aria-label={`${item.sku} 재발송 품목 삭제`}
                            className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {reshipError && <p className="text-[11px] font-medium text-red-600">{reshipError}</p>}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Save button */}
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          onClick={saveInspection}
          disabled={isPending}
          className="w-full"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {isPending ? '저장 중...' : isInspectionDone ? '검수 결과 수정 저장' : '물류 검수 완료 저장'}
        </Button>
      </div>

      {/* Claim status transition bar with inspection completion gate */}
      <div className="space-y-1.5 border-t border-gray-200 pt-2.5">
        <div className="flex items-center justify-between text-xs font-semibold text-gray-700">
          <span>클레임 상태 처리</span>
          <span className="text-[11px] font-normal text-gray-500">
            현재: {CLAIM_STATUS_LABELS[currentStatus as ClaimStatus] ?? currentStatus}
          </span>
        </div>

        {isCompleteBlocked && currentStatus !== 'completed' && (
          <div className="flex items-start gap-1.5 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{INSPECTION_REQUIRED_MESSAGE}</span>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {currentStatus !== 'processing' && currentStatus !== 'completed' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => changeClaimStatus('processing')}
              disabled={isPending}
              className="h-7 px-2.5 text-xs"
            >
              진행중
            </Button>
          )}
          {currentStatus !== 'completed' && (
            <Button
              type="button"
              size="sm"
              onClick={() => changeClaimStatus('completed')}
              disabled={isPending || isCompleteBlocked}
              title={isCompleteBlocked ? INSPECTION_REQUIRED_MESSAGE : '검수 완료 후 최종 완료 처리'}
              className="h-7 bg-emerald-600 px-2.5 text-xs text-white hover:bg-emerald-700 disabled:bg-gray-300 disabled:text-gray-600"
            >
              {isCompleteBlocked && <Lock className="h-3 w-3" />}
              최종 완료
            </Button>
          )}
          {currentStatus !== 'rejected' && currentStatus !== 'completed' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => changeClaimStatus('rejected')}
              disabled={isPending}
              className="h-7 border-rose-200 px-2.5 text-xs text-rose-700 hover:bg-rose-50"
            >
              반려
            </Button>
          )}
          {currentStatus !== 'withdrawn' && currentStatus !== 'completed' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => changeClaimStatus('withdrawn')}
              disabled={isPending}
              className="h-7 px-2.5 text-xs text-gray-600"
            >
              철회
            </Button>
          )}
        </div>
      </div>

      {message && (
        <p
          role="status"
          className={`rounded px-2 py-1.5 text-xs ${
            message.tone === 'error'
              ? 'bg-red-50 text-red-700'
              : message.tone === 'success'
                ? 'bg-emerald-50 text-emerald-800'
                : 'bg-gray-100 text-gray-700'
          }`}
        >
          {message.text}
        </p>
      )}
    </section>
  )
}
