'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ExternalLink, Loader2, Package, Truck, X } from 'lucide-react'

export interface CsOrderDetailFallback {
  marketplaceName?: string | null
  marketplaceOrderId?: string | null
  marketplaceReferenceId?: string | null
  productName?: string | null
  optionName?: string | null
  buyerName?: string | null
  recipientName?: string | null
  trackingNumber?: string | null
  carrierName?: string | null
  requestedAt?: string | null
  description?: string | null
  processingMemo?: string | null
}

interface OrderSummaryPayload {
  id: string
  internalNo: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  status: string
  statusLabel: string
  marketplaceStatus: string | null
  orderedAt: string
  totalAmount: number
  shippingFee: number | null
  buyerName: string
  recipientName: string
  deliveryMessage: string | null
  logisticsMessage: string | null
  isHeld: boolean
  holdReason: string | null
  items: Array<{
    id: string
    productName: string
    optionName: string | null
    sku: string | null
    quantity: number
    unitPrice: number
  }>
  shipments: Array<{
    id: string
    carrierName: string
    trackingNumber: string
    uploadStatus: string
    shippedAt: string | null
  }>
  claims: Array<{
    id: string
    claimType: string
    claimTypeLabel: string
    claimStatus: string
    claimStatusLabel: string
    reason: string | null
    requestedAt: string
    inspectionSummary: string | null
  }>
  memos: Array<{
    id: string
    memoType: string
    content: string
    createdAt: string
  }>
}

interface CsOrderDetailModalProps {
  open: boolean
  onClose: () => void
  orderId: string | null
  fallback?: CsOrderDetailFallback | null
}

function formatDateTimeKst(value: string | null | undefined) {
  if (!value) return '-'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Seoul',
  }).format(parsed)
}

function formatKrw(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '-'
  return `${Math.round(value).toLocaleString('ko-KR')}원`
}

export function CsOrderDetailModal({
  open,
  onClose,
  orderId,
  fallback = null,
}: CsOrderDetailModalProps) {
  const [fetched, setFetched] = useState<{
    orderId: string | null
    order: OrderSummaryPayload | null
    error: string | null
  }>({ orderId: null, order: null, error: null })

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  useEffect(() => {
    if (!open || !orderId) return

    const controller = new AbortController()

    fetch(`/api/cs/orders/${orderId}/summary`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as {
          order?: OrderSummaryPayload
          error?: string
        } | null
        if (!res.ok || !body?.order) {
          throw new Error(body?.error ?? '주문 요약을 불러오지 못했습니다.')
        }
        setFetched({ orderId, order: body.order, error: null })
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setFetched({
          orderId,
          order: null,
          error: err instanceof Error ? err.message : '주문 요약을 불러오지 못했습니다.',
        })
      })

    return () => controller.abort()
  }, [open, orderId])

  if (!open) return null

  const loading = Boolean(orderId && fetched.orderId !== orderId)
  const order = orderId && fetched.orderId === orderId ? fetched.order : null
  const error = orderId && fetched.orderId === orderId ? fetched.error : null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="주문 상세 요약"
      data-testid="cs-order-detail-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-2 border-b bg-gray-50/90 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-sm font-semibold text-gray-950">주문 상세 요약</h2>
              {order ? (
                <span className="inline-flex rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
                  {order.statusLabel}
                  {order.marketplaceStatus ? ` · ${order.marketplaceStatus}` : ''}
                </span>
              ) : !orderId ? (
                <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                  사방넷/외부 과거 출고 주문(단독 접수)
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-600">
              <span>{order?.marketplaceName ?? fallback?.marketplaceName ?? '-'}</span>
              <span className="font-mono text-gray-900">
                {order?.marketplaceOrderId ?? fallback?.marketplaceOrderId ?? '-'}
              </span>
              {order?.internalNo && (
                <span className="text-gray-400">#{order.internalNo}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="주문 상세 팝업 닫기"
            className="rounded-md p-1 text-gray-400 hover:bg-gray-200/70 hover:text-gray-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs text-gray-800">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              주문 정보를 불러오는 중...
            </div>
          ) : error ? (
            <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800">
              <div className="font-semibold">{error}</div>
              {fallback?.marketplaceOrderId && (
                <div className="text-[11px] text-rose-700">
                  주문번호: <span className="font-mono">{fallback.marketplaceOrderId}</span>
                </div>
              )}
            </div>
          ) : order ? (
            <>
              {/* Basic Info */}
              <section className="grid grid-cols-2 gap-2 rounded-lg border bg-gray-50/70 p-2.5">
                <div>
                  <div className="text-[10px] font-medium text-gray-500">주문일시</div>
                  <div className="mt-0.5 font-medium text-gray-900">
                    {formatDateTimeKst(order.orderedAt)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-medium text-gray-500">결제금액</div>
                  <div className="mt-0.5 font-semibold text-gray-950">
                    {formatKrw(order.totalAmount)}
                    {order.shippingFee != null && order.shippingFee > 0 && (
                      <span className="ml-1 font-normal text-gray-500">
                        (배송비 {formatKrw(order.shippingFee)})
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-medium text-gray-500">구매자 / 수령인</div>
                  <div className="mt-0.5 text-gray-900">
                    {order.buyerName} / {order.recipientName}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-medium text-gray-500">보류 / 물류메세지</div>
                  <div className="mt-0.5 text-gray-900">
                    {order.isHeld
                      ? `보류(${order.holdReason || '사유 미기재'})`
                      : order.logisticsMessage || '-'}
                  </div>
                </div>
                {order.deliveryMessage && (
                  <div className="col-span-2 border-t pt-1.5">
                    <div className="text-[10px] font-medium text-gray-500">배송메모</div>
                    <div className="mt-0.5 text-gray-800">{order.deliveryMessage}</div>
                  </div>
                )}
              </section>

              {/* Items */}
              <section className="space-y-1.5">
                <div className="flex items-center gap-1 font-semibold text-gray-700">
                  <Package className="h-3.5 w-3.5" />
                  주문 상품 ({order.items.length}건)
                </div>
                <div className="divide-y rounded-lg border bg-white">
                  {order.items.length === 0 ? (
                    <div className="p-2.5 text-gray-400">등록된 품목이 없습니다.</div>
                  ) : (
                    order.items.map((item) => (
                      <div key={item.id} className="flex items-start justify-between gap-2 p-2.5">
                        <div className="min-w-0">
                          <div data-no-translate className="font-medium text-gray-950">
                            {item.productName}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-gray-500">
                            {item.optionName && <span data-no-translate>{item.optionName}</span>}
                            {item.sku && (
                              <span
                                data-no-translate
                                className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[10px] text-gray-700"
                              >
                                {item.sku}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-semibold text-gray-900">{item.quantity}개</div>
                          <div className="text-[11px] text-gray-500">
                            {formatKrw(item.unitPrice)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Shipments */}
              <section className="space-y-1.5">
                <div className="flex items-center gap-1 font-semibold text-gray-700">
                  <Truck className="h-3.5 w-3.5" />
                  배송 · 송장 ({order.shipments.length}건)
                </div>
                <div className="rounded-lg border bg-white p-2.5">
                  {order.shipments.length === 0 ? (
                    <div className="text-gray-400">등록된 송장이 없습니다.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {order.shipments.map((s) => (
                        <div
                          key={s.id}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-medium text-gray-900">{s.carrierName}</span>{' '}
                            <span className="font-mono text-gray-800">{s.trackingNumber}</span>
                          </div>
                          <div className="text-[11px] text-gray-500">
                            {s.shippedAt ? `스캔 ${formatDateTimeKst(s.shippedAt)}` : '미스캔'} ·{' '}
                            {s.uploadStatus}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* Linked Claims */}
              {order.claims.length > 0 && (
                <section className="space-y-1.5">
                  <div className="font-semibold text-gray-700">
                    연결된 클레임 ({order.claims.length}건)
                  </div>
                  <div className="space-y-1.5">
                    {order.claims.map((c) => (
                      <div key={c.id} className="rounded-lg border bg-amber-50/50 p-2">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-semibold text-amber-950">
                            {c.claimTypeLabel} · {c.claimStatusLabel}
                          </span>
                          <span className="text-[11px] text-gray-500">
                            {formatDateTimeKst(c.requestedAt)}
                          </span>
                        </div>
                        {c.reason && <p className="mt-0.5 text-gray-700">{c.reason}</p>}
                        {c.inspectionSummary && (
                          <span className="mt-1 inline-flex rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                            {c.inspectionSummary}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Memos */}
              {order.memos.length > 0 && (
                <section className="space-y-1.5">
                  <div className="font-semibold text-gray-700">
                    주문 메모 ({order.memos.length}건)
                  </div>
                  <div className="max-h-36 space-y-1.5 overflow-y-auto">
                    {order.memos.map((m) => (
                      <div key={m.id} className="rounded border bg-gray-50 p-2">
                        <div className="text-[10px] text-gray-400">
                          {formatDateTimeKst(m.createdAt)} · {m.memoType}
                        </div>
                        <div className="mt-0.5 whitespace-pre-wrap text-gray-800">{m.content}</div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          ) : (
            /* Standalone Orderless Claim/Inquiry Fallback View */
            <div className="space-y-3">
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-amber-950">
                <div className="font-semibold">사방넷/외부 과거 출고 주문(단독 접수)</div>
                <p className="mt-0.5 text-[11px] text-amber-900">
                  SaaS 원주문과 연결되지 않은 외부/과거 출고 건입니다. 아래에 접수된 주문 요약 정보를 확인하고 검수·CS 처리를 이어갈 수 있습니다.
                </p>
              </div>
              <dl className="grid grid-cols-[88px_1fr] gap-y-1.5 rounded-lg border bg-gray-50/70 p-3">
                <dt className="text-gray-500">판매처</dt>
                <dd className="font-medium text-gray-900">{fallback?.marketplaceName ?? '-'}</dd>
                <dt className="text-gray-500">원주문번호</dt>
                <dd className="font-mono text-gray-900">{fallback?.marketplaceOrderId ?? '-'}</dd>
                {fallback?.marketplaceReferenceId && (
                  <>
                    <dt className="text-gray-500">클레임/참조ID</dt>
                    <dd className="font-mono text-gray-700">{fallback.marketplaceReferenceId}</dd>
                  </>
                )}
                <dt className="text-gray-500">상품명</dt>
                <dd data-no-translate className="font-medium text-gray-900">
                  {fallback?.productName ?? '-'}
                </dd>
                {fallback?.optionName && (
                  <>
                    <dt className="text-gray-500">옵션</dt>
                    <dd data-no-translate className="text-gray-800">{fallback.optionName}</dd>
                  </>
                )}
                <dt className="text-gray-500">구매자/수령인</dt>
                <dd className="text-gray-900">
                  {fallback?.buyerName ?? fallback?.recipientName ?? '-'}
                </dd>
                {fallback?.trackingNumber && (
                  <>
                    <dt className="text-gray-500">원송장</dt>
                    <dd className="font-mono text-gray-900">
                      {fallback.carrierName ? `${fallback.carrierName} ` : ''}
                      {fallback.trackingNumber}
                    </dd>
                  </>
                )}
                {fallback?.requestedAt && (
                  <>
                    <dt className="text-gray-500">접수일시</dt>
                    <dd className="text-gray-800">{formatDateTimeKst(fallback.requestedAt)}</dd>
                  </>
                )}
                {fallback?.description && (
                  <>
                    <dt className="text-gray-500">접수 사유</dt>
                    <dd className="whitespace-pre-wrap text-gray-800">{fallback.description}</dd>
                  </>
                )}
                {fallback?.processingMemo && (
                  <>
                    <dt className="text-gray-500">처리 메모</dt>
                    <dd className="whitespace-pre-wrap text-gray-700">{fallback.processingMemo}</dd>
                  </>
                )}
              </dl>
            </div>
          )}
        </div>

        {/* Compact Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-gray-50/80 px-4 py-2.5 text-xs">
          {orderId ? (
            <Link
              href={`/orders/${orderId}`}
              className="inline-flex items-center gap-1 font-medium text-gray-600 hover:text-blue-700 hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              전체 주문 화면 열기
            </Link>
          ) : (
            <span className="text-[11px] text-gray-400">원주문 미연동 건</span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border bg-white px-3 py-1 font-medium text-gray-700 hover:bg-gray-100"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  )
}
