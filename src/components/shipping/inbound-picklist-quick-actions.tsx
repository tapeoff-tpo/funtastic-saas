'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Download, Loader2, PackageCheck } from 'lucide-react'
import { toast } from 'sonner'

function getKstTodayCompact(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026'
  const m = parts.find((p) => p.type === 'month')?.value ?? '01'
  const d = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${y}${m}${d}`
}

export function InboundPicklistQuickActions({ targetDate }: { targetDate?: string }) {
  const [downloading, setDownloading] = useState(false)

  const queueHref = targetDate
    ? `/shipping/scan?tab=reprint_queue&date=${encodeURIComponent(targetDate)}`
    : '/shipping/scan?tab=reprint_queue'

  async function handleQuickDownload() {
    if (downloading) return
    setDownloading(true)
    try {
      const sp = new URLSearchParams()
      if (targetDate) sp.set('date', targetDate)
      const qs = sp.toString()
      const res = await fetch(`/api/shipping/reprint-queue/picklist${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        cache: 'no-store',
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null
        toast.error(err?.error || '하차 즉시 분리 피킹표 다운로드에 실패했습니다.')
        return
      }
      const blob = await res.blob()
      const compact = (targetDate ?? '').replace(/-/g, '') || getKstTodayCompact()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `하차즉시분리_피킹표_${compact}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)

      const skuCount = res.headers.get('X-Picklist-Sku-Count') ?? '0'
      const separateQty = res.headers.get('X-Picklist-Separate-Qty') ?? '0'
      toast.success(`하차 즉시 분리 피킹표 다운로드 완료 (${skuCount}종 · 총 ${separateQty}개 분리)`)
    } catch {
      toast.error('피킹표 다운로드 중 네트워크 오류가 발생했습니다.')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div
      className="inline-flex flex-wrap items-center gap-1.5"
      data-testid="import-documents-picklist-actions"
    >
      <Link
        href={queueHref}
        data-testid="import-documents-picklist-link"
        className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-100"
      >
        <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
        <span>📦 하차 분리 피킹표 · 재출력 대기열</span>
      </Link>
      <button
        type="button"
        data-testid="import-documents-picklist-xlsx-btn"
        onClick={() => void handleQuickDownload()}
        disabled={downloading}
        className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50"
      >
        {downloading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>{downloading ? '생성 중...' : '피킹표(.xlsx)'}</span>
      </button>
    </div>
  )
}
