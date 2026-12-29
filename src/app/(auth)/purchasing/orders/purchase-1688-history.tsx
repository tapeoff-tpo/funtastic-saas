'use client'

import { useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import type { Purchase1688HistoryEntry } from '@/lib/purchasing/purchase-1688-history'

function OrderNumberActions({ number }: { number: string }) {
  const [result, setResult] = useState<'success' | 'error'>()
  const searchUrl = new URL('https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html')
  searchUrl.search = new URLSearchParams({ orderIds: number, page: '1', pageSize: '10' }).toString()

  async function copy() {
    try {
      await navigator.clipboard.writeText(number)
      setResult('success')
    } catch {
      setResult('error')
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <a href={searchUrl.toString()} target="_blank" rel="noopener noreferrer" data-no-translate
        aria-label={number + ' 1688 주문 검색 (새 탭)'}
        className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-xs text-primary underline underline-offset-2 hover:no-underline">
        {number}<ExternalLink className="size-3" aria-hidden="true" />
      </a>
      <button type="button" onClick={copy} aria-label={number + ' 주문번호 복사'}
        className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs hover:bg-muted">
        <Copy className="size-3" aria-hidden="true" />{result === 'success' ? '복사됨' : '복사'}
      </button>
      {result === 'success' && <span role="status" className="sr-only">주문번호를 복사했습니다.</span>}
      {result === 'error' && <span role="status" className="text-xs text-destructive">번호를 선택해 복사해 주세요.</span>}
    </div>
  )
}

export function Purchase1688History({ entries, unavailable = false }: {
  entries: readonly Purchase1688HistoryEntry[]
  unavailable?: boolean
}) {
  if (entries.length === 0) {
    return <span className="text-xs text-muted-foreground">
      {unavailable ? '구매 이력 조회 실패' : '등록된 1688 구매 이력 없음'}
    </span>
  }

  return (
    <details className="text-left text-xs">
      <summary className="w-fit cursor-pointer rounded-sm py-1 font-medium text-primary">구매 이력 {entries.length}건 보기</summary>
      <div className="mt-1 max-h-56 space-y-1.5 overflow-y-auto rounded-md border border-border bg-muted/25 p-2">
        {entries.map((entry) => (
          <div key={entry.orderNumber} className="space-y-1 rounded border border-border bg-background p-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
              <span>{entry.date ?? '일자 미기재'}</span>
              {entry.optionName && <span>{entry.optionName}</span>}
              <span>{entry.quantity === null ? '수량 확인 필요' : entry.quantity.toLocaleString('ko-KR') + '개'}</span>
              {entry.unitPriceCny !== null && <span>¥{entry.unitPriceCny.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}/개</span>}
            </div>
            <OrderNumberActions number={entry.orderNumber} />
          </div>
        ))}
      </div>
    </details>
  )
}
