'use client'

import type { MouseEvent } from 'react'
import Link from 'next/link'
import { RotateCcw } from 'lucide-react'
import {
  INQUIRY_SUMMARY_BUCKETS,
  type InquiryReplyStatusFilterValue,
  type InquirySummaryBucketKey,
} from '@/lib/cs/inquiry-reply'
import type {
  InquiryMarketplaceSummary as InquiryMarketplaceSummaryData,
  InquirySummaryCounts,
} from '@/lib/cs/inquiry-workbench-queries'

interface InquiryMarketplaceSummaryProps {
  summary: InquiryMarketplaceSummaryData
  basePath?: string
  selectedMarketplace: string
  selectedReplyStatus: InquiryReplyStatusFilterValue
  search: string
  workstream: string
  hasActiveFilters: boolean
  onBeforeNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void
}

function bucketTone(key: InquirySummaryBucketKey, count: number, active: boolean): string {
  if (active) {
    switch (key) {
      case 'pending':
        return 'bg-amber-600 text-white ring-2 ring-amber-700 font-semibold'
      case 'in_progress':
        return 'bg-indigo-600 text-white ring-2 ring-indigo-700 font-semibold'
      case 'processing':
        return 'bg-blue-600 text-white ring-2 ring-blue-700 font-semibold'
      case 'completed':
        return 'bg-emerald-600 text-white ring-2 ring-emerald-700 font-semibold'
      case 'failed_held':
        return 'bg-rose-600 text-white ring-2 ring-rose-700 font-semibold'
    }
  }

  if (count === 0) {
    return 'bg-gray-50 text-gray-400 ring-1 ring-gray-200 hover:bg-gray-100 hover:text-gray-600'
  }

  switch (key) {
    case 'pending':
      return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100'
    case 'in_progress':
      return 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100'
    case 'processing':
      return 'bg-blue-50 text-blue-800 ring-1 ring-blue-200 hover:bg-blue-100'
    case 'completed':
      return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100'
    case 'failed_held':
      return 'bg-rose-50 text-rose-800 ring-1 ring-rose-200 hover:bg-rose-100'
  }
}

function bucketSubHint(key: InquirySummaryBucketKey, counts: InquirySummaryCounts): string | null {
  if (key === 'in_progress' && counts.in_progress > 0) {
    return `초안 ${counts.drafted} · 승인 ${counts.approved}`
  }
  if (key === 'failed_held' && counts.failed_held > 0) {
    return `실패 ${counts.failed} · 보류 ${counts.held}`
  }
  return null
}

function isBucketActive(
  selectedMarketplace: string,
  selectedReplyStatus: InquiryReplyStatusFilterValue,
  rowMarketplace: string,
  bucketKey: InquirySummaryBucketKey,
): boolean {
  if (selectedMarketplace !== rowMarketplace) return false
  if (selectedReplyStatus === bucketKey) return true
  if (
    bucketKey === 'in_progress'
    && (selectedReplyStatus === 'drafted' || selectedReplyStatus === 'approved')
  ) {
    return true
  }
  if (
    bucketKey === 'failed_held'
    && (selectedReplyStatus === 'failed' || selectedReplyStatus === 'held')
  ) {
    return true
  }
  return false
}

export function InquiryMarketplaceSummary({
  summary,
  basePath = '/cs/inquiries',
  selectedMarketplace,
  selectedReplyStatus,
  search,
  workstream,
  hasActiveFilters,
  onBeforeNavigate,
}: InquiryMarketplaceSummaryProps) {
  const buildCellHref = (marketplace: string, replyStatus: string) => {
    const sp = new URLSearchParams()
    if (workstream && workstream !== 'all') sp.set('workstream', workstream)
    if (marketplace) sp.set('marketplace', marketplace)
    if (replyStatus) sp.set('replyStatus', replyStatus)
    if (search.trim()) sp.set('search', search.trim())
    sp.set('page', '1')
    return `${basePath}?${sp.toString()}`
  }

  return (
    <section
      aria-label="몰별 문의 상태 요약"
      className="rounded-md border border-gray-200 bg-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-semibold text-gray-800">몰별 문의 답변 현황</h2>
          <span className="text-[11px] text-gray-500">
            셀 클릭 시 해당 몰·상태로 즉시 필터링됩니다 (0건 셀도 선택 가능)
          </span>
        </div>
        <Link
          href={basePath}
          onClick={onBeforeNavigate}
          className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ring-1 transition ${
            hasActiveFilters
              ? 'bg-gray-900 text-white ring-gray-900 hover:bg-gray-800'
              : 'bg-gray-50 text-gray-500 ring-gray-200 hover:bg-gray-100 hover:text-gray-800'
          }`}
        >
          <RotateCcw className="h-3 w-3" />
          전체 초기화
        </Link>
      </div>

      {/* Desktop / Tablet Compact Matrix Table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="min-w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50/80 text-gray-600">
              <th className="px-3 py-1.5 text-left font-medium">쇼핑몰</th>
              {INQUIRY_SUMMARY_BUCKETS.map((bucket) => (
                <th key={bucket.key} className="px-2 py-1.5 text-center font-medium">
                  {bucket.label}
                </th>
              ))}
              <th className="px-3 py-1.5 text-right font-medium">합계</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {/* Total Row */}
            <tr className="bg-slate-50/70 font-medium">
              <td className="px-3 py-1.5">
                <Link
                  href={buildCellHref('', '')}
                  onClick={onBeforeNavigate}
                  aria-current={!selectedMarketplace && !selectedReplyStatus ? 'true' : undefined}
                  className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 ${
                    !selectedMarketplace && !selectedReplyStatus
                      ? 'bg-gray-900 text-white'
                      : 'text-gray-900 hover:bg-gray-200/70'
                  }`}
                >
                  전체 합계
                </Link>
              </td>
              {INQUIRY_SUMMARY_BUCKETS.map((bucket) => {
                const count = summary.totals[bucket.key]
                const active = isBucketActive(
                  selectedMarketplace,
                  selectedReplyStatus,
                  '',
                  bucket.key,
                )
                const subHint = bucketSubHint(bucket.key, summary.totals)
                return (
                  <td key={bucket.key} className="px-2 py-1.5 text-center">
                    <Link
                      href={buildCellHref('', bucket.key)}
                      onClick={onBeforeNavigate}
                      aria-label={`전체 합계 ${bucket.label} ${count}건`}
                      aria-current={active ? 'true' : undefined}
                      title={subHint ?? `전체 합계 · ${bucket.label}`}
                      className={`inline-flex min-w-[3.25rem] flex-col items-center justify-center rounded px-2 py-0.5 transition ${bucketTone(
                        bucket.key,
                        count,
                        active,
                      )}`}
                    >
                      <span>{count.toLocaleString('ko-KR')}</span>
                      {subHint && (
                        <span className="text-[10px] opacity-80">{subHint}</span>
                      )}
                    </Link>
                  </td>
                )
              })}
              <td className="px-3 py-1.5 text-right font-semibold text-gray-900">
                <Link
                  href={buildCellHref('', '')}
                  onClick={onBeforeNavigate}
                  className="rounded px-1.5 py-0.5 hover:bg-gray-200/70"
                >
                  {summary.totals.total.toLocaleString('ko-KR')}
                </Link>
              </td>
            </tr>

            {/* Per-Marketplace Rows */}
            {summary.rows.map((row) => {
              const mallAllActive =
                selectedMarketplace === row.marketplaceId && !selectedReplyStatus
              return (
                <tr key={row.marketplaceId} className="hover:bg-gray-50/60">
                  <td className="px-3 py-1.5">
                    <Link
                      href={buildCellHref(row.marketplaceId, '')}
                      onClick={onBeforeNavigate}
                      aria-current={mallAllActive ? 'true' : undefined}
                      className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 ${
                        mallAllActive
                          ? 'bg-gray-900 font-semibold text-white'
                          : 'font-medium text-gray-800 hover:bg-gray-100'
                      }`}
                    >
                      <span>{row.marketplaceName}</span>
                      <span
                        className={`text-[10px] ${
                          mallAllActive ? 'text-gray-300' : 'text-gray-400'
                        }`}
                      >
                        {row.marketplaceId}
                      </span>
                    </Link>
                  </td>
                  {INQUIRY_SUMMARY_BUCKETS.map((bucket) => {
                    const count = row.counts[bucket.key]
                    const active = isBucketActive(
                      selectedMarketplace,
                      selectedReplyStatus,
                      row.marketplaceId,
                      bucket.key,
                    )
                    const subHint = bucketSubHint(bucket.key, row.counts)
                    return (
                      <td key={bucket.key} className="px-2 py-1.5 text-center">
                        <Link
                          href={buildCellHref(row.marketplaceId, bucket.key)}
                          onClick={onBeforeNavigate}
                          aria-label={`${row.marketplaceName} ${bucket.label} ${count}건`}
                          aria-current={active ? 'true' : undefined}
                          title={subHint ?? `${row.marketplaceName} · ${bucket.label}`}
                          className={`inline-flex min-w-[3.25rem] flex-col items-center justify-center rounded px-2 py-0.5 transition ${bucketTone(
                            bucket.key,
                            count,
                            active,
                          )}`}
                        >
                          <span>{count.toLocaleString('ko-KR')}</span>
                          {subHint && (
                            <span className="text-[10px] opacity-80">{subHint}</span>
                          )}
                        </Link>
                      </td>
                    )
                  })}
                  <td className="px-3 py-1.5 text-right font-medium text-gray-700">
                    <Link
                      href={buildCellHref(row.marketplaceId, '')}
                      onClick={onBeforeNavigate}
                      className="rounded px-1.5 py-0.5 hover:bg-gray-100"
                    >
                      {row.counts.total.toLocaleString('ko-KR')}
                    </Link>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile Collapsible Cards */}
      <div className="space-y-2 p-2.5 md:hidden">
        <div className="rounded border border-gray-200 bg-slate-50 p-2.5">
          <div className="mb-2 flex items-center justify-between text-xs font-semibold text-gray-900">
            <span>전체 합계</span>
            <span>{summary.totals.total.toLocaleString('ko-KR')}건</span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {INQUIRY_SUMMARY_BUCKETS.map((bucket) => {
              const count = summary.totals[bucket.key]
              const active = isBucketActive(
                selectedMarketplace,
                selectedReplyStatus,
                '',
                bucket.key,
              )
              return (
                <Link
                  key={bucket.key}
                  href={buildCellHref('', bucket.key)}
                  onClick={onBeforeNavigate}
                  aria-current={active ? 'true' : undefined}
                  className={`flex flex-col items-center rounded px-1.5 py-1 text-center text-[11px] ${bucketTone(
                    bucket.key,
                    count,
                    active,
                  )}`}
                >
                  <span className="truncate text-[10px]">{bucket.label}</span>
                  <span className="font-semibold">{count.toLocaleString('ko-KR')}</span>
                </Link>
              )
            })}
          </div>
        </div>

        {summary.rows.map((row) => (
          <details
            key={row.marketplaceId}
            open={selectedMarketplace === row.marketplaceId}
            className="rounded border border-gray-200 bg-white"
          >
            <summary className="flex cursor-pointer items-center justify-between px-3 py-2 text-xs font-medium text-gray-900">
              <span>
                {row.marketplaceName}{' '}
                <span className="text-[11px] text-gray-400">({row.marketplaceId})</span>
              </span>
              <span className="rounded bg-gray-100 px-2 py-0.5 text-[11px] text-gray-700">
                {row.counts.total.toLocaleString('ko-KR')}건
              </span>
            </summary>
            <div className="border-t border-gray-100 px-2.5 py-2">
              <div className="grid grid-cols-5 gap-1">
                {INQUIRY_SUMMARY_BUCKETS.map((bucket) => {
                  const count = row.counts[bucket.key]
                  const active = isBucketActive(
                    selectedMarketplace,
                    selectedReplyStatus,
                    row.marketplaceId,
                    bucket.key,
                  )
                  return (
                    <Link
                      key={bucket.key}
                      href={buildCellHref(row.marketplaceId, bucket.key)}
                      onClick={onBeforeNavigate}
                      aria-current={active ? 'true' : undefined}
                      className={`flex flex-col items-center rounded px-1.5 py-1 text-center text-[11px] ${bucketTone(
                        bucket.key,
                        count,
                        active,
                      )}`}
                    >
                      <span className="truncate text-[10px]">{bucket.label}</span>
                      <span className="font-semibold">{count.toLocaleString('ko-KR')}</span>
                    </Link>
                  )
                })}
              </div>
            </div>
          </details>
        ))}
      </div>
    </section>
  )
}
