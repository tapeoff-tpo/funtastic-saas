'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ExternalLink, Gift, Trash2, X } from 'lucide-react'
import type { AppliedGiftItem } from '@/lib/orders/gift-item'

const MARKETPLACE_LABELS: Record<string, string> = {
  coupang: '쿠팡',
  naver: '네이버',
  smartstore: '스마트스토어',
  gmarket: 'G마켓',
  auction: '옥션',
  elevenst: '11번가',
  '11st': '11번가',
  cafe24: 'Cafe24',
  domeggook: '도매꾹',
  tobizon: '투비즈온',
  domesin: '도매의신',
  specialoffer: '스페셜오퍼',
  'banana-b2b': '바나나B2B',
  ohouse: '오늘의집',
  ssgmall: '신세계몰',
  cjonestyle: 'CJ온스타일',
  ably: '에이블리',
  'hyundai-hmall': '현대홈쇼핑',
  'gs-shop': 'GS샵',
  'kakao-gift': '카카오선물하기',
  'kakao-store': '카카오쇼핑하기',
  esm: 'ESM',
  always: '올웨이즈',
  zigzag: '지그재그',
  'toss-shopping': '토스쇼핑',
  ownerclan: '오너클랜',
  onchannel: '온채널',
  '10x10': '텐바이텐',
}

function getMarketplaceLabel(id: string): string {
  return MARKETPLACE_LABELS[id] ?? id
}

export interface GiftApplyResultDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  applied: number
  skipped?: number
  items: AppliedGiftItem[]
  onOpenOrderDetail?: (orderId: string) => void
}

export function GiftApplyResultDialog({
  open,
  onOpenChange,
  applied,
  skipped = 0,
  items,
  onOpenOrderDetail,
}: GiftApplyResultDialogProps) {
  const router = useRouter()
  const [removedIds, setRemovedIds] = useState<Record<string, boolean>>({})
  const [removingId, setRemovingId] = useState<string | null>(null)

  if (!open) return null

  const removedCount = items.filter((item) => Boolean(removedIds[item.itemId])).length
  const activeCount = Math.max(0, applied - removedCount)
  const activeOrderCount = new Set(
    items.filter((item) => !removedIds[item.itemId]).map((item) => item.orderId),
  ).size

  const handleOpenDetail = (orderId: string) => {
    if (onOpenOrderDetail) {
      onOpenOrderDetail(orderId)
      return
    }
    router.push(`/orders/${orderId}`)
  }

  const handleRemoveGift = async (item: AppliedGiftItem) => {
    if (removingId) return
    if (!window.confirm('이 사은품을 주문에서 삭제하시겠습니까?')) return

    setRemovingId(item.itemId)
    try {
      const res = await fetch(`/api/orders/${item.orderId}/items/${item.itemId}`, {
        method: 'DELETE',
      })
      const data = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) {
        toast.error(data.error ?? '사은품 삭제에 실패했습니다.')
        return
      }
      setRemovedIds((prev) => ({ ...prev, [item.itemId]: true }))
      toast.success('사은품을 삭제했습니다.')
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '사은품 삭제에 실패했습니다.')
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false)
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="gift-apply-result-title"
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b bg-rose-50/60 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-rose-100 text-rose-700">
              <Gift className="h-4 w-4" />
            </span>
            <div>
              <h2 id="gift-apply-result-title" className="text-base font-semibold text-slate-900">
                사은품 적용 결과 ({activeCount}건)
              </h2>
              <p className="text-xs text-muted-foreground">
                적용 주문 {activeOrderCount}건 · 사은품 품목 {activeCount}건
                {skipped > 0 ? ` · 미적용/기존적용 ${skipped}건` : ''}
                {removedCount > 0 ? ` · 취소 ${removedCount}건` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded p-1 text-muted-foreground hover:bg-white/80 hover:text-foreground"
            aria-label="사은품 적용 결과 닫기"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {items.length === 0 ? (
            <div className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
              적용된 사은품 상세 내역이 없습니다.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="min-w-full divide-y text-xs">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold text-muted-foreground">주문번호</th>
                    <th className="px-3 py-2 text-left font-semibold text-muted-foreground">적용 규칙</th>
                    <th className="px-3 py-2 text-left font-semibold text-muted-foreground">사은품 정보</th>
                    <th className="px-3 py-2 text-right font-semibold text-muted-foreground">수량</th>
                    <th className="px-3 py-2 text-right font-semibold text-muted-foreground">작업</th>
                  </tr>
                </thead>
                <tbody className="divide-y bg-white">
                  {items.map((item) => {
                    const isRemoved = Boolean(removedIds[item.itemId])
                    const isRemoving = removingId === item.itemId
                    return (
                      <tr
                        key={item.itemId}
                        className={isRemoved ? 'bg-slate-50 text-muted-foreground' : 'hover:bg-rose-50/30'}
                      >
                        <td className="px-3 py-2.5 align-middle">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                              {getMarketplaceLabel(item.marketplaceId)}
                            </span>
                            <span className="font-mono font-medium text-slate-900">
                              {item.marketplaceOrderId}
                            </span>
                          </div>
                          {item.internalNo && (
                            <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                              #{item.internalNo}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-middle">
                          <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800">
                            {item.ruleName}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex shrink-0 items-center rounded border border-rose-300 bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                              사은품
                            </span>
                            <span
                              data-no-translate
                              className={`font-medium ${isRemoved ? 'line-through' : 'text-slate-900'}`}
                            >
                              {item.giftProductName}
                            </span>
                            {item.giftOptionName && (
                              <span data-no-translate className="text-[11px] text-muted-foreground">
                                ({item.giftOptionName})
                              </span>
                            )}
                          </div>
                          <div data-no-translate className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                            {item.giftSku}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right align-middle font-semibold tabular-nums">
                          × {item.giftQuantity}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right align-middle">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenDetail(item.orderId)}
                              className="inline-flex items-center gap-1 rounded border bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-muted"
                            >
                              <ExternalLink className="h-3 w-3" />
                              주문상세
                            </button>
                            {isRemoved ? (
                              <span className="inline-flex items-center rounded border border-slate-200 bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-500">
                                취소됨
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleRemoveGift(item)}
                                disabled={isRemoving}
                                className="inline-flex items-center gap-1 rounded border border-red-200 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                {isRemoving ? '삭제 중...' : '사은품 삭제'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t bg-muted/20 px-5 py-3">
          <button
            type="button"
            onClick={() => {
              onOpenChange(false)
              router.push('/orders?tab=all&datePreset=all&hasGift=true')
            }}
            className="text-xs font-medium text-rose-700 hover:underline"
          >
            사은품 포함 주문 전체 보기 →
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            확인
          </button>
        </div>
      </div>
    </div>
  )
}
