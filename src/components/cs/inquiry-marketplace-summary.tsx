'use client'

import { useMemo, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react'
import {
  ACTIVE_INQUIRY_SUMMARY_BUCKETS,
  DEFAULT_INQUIRY_PAGE_SIZE,
  INQUIRY_SUMMARY_BUCKETS,
  isCompletedInquiryFilter,
  type InquiryReplyStatusFilterValue,
  type InquirySummaryBucketKey,
} from '@/lib/cs/inquiry-reply'
import type {
  InquiryMarketplaceSummary as InquiryMarketplaceSummaryData,
  InquiryMarketplaceSummaryRow,
  InquirySummaryCounts,
} from '@/lib/cs/inquiry-workbench-queries'

interface InquiryMarketplaceSummaryProps {
  summary: InquiryMarketplaceSummaryData
  basePath?: string
  selectedMarketplace: string
  selectedReplyStatus: InquiryReplyStatusFilterValue
  search: string
  workstream: string
  sort?: string
  pageSize?: number
  hasActiveFilters: boolean
  onBeforeNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void
}

const SHORT_BUCKET_LABELS: Record<InquirySummaryBucketKey, string> = {
  unanswered: '미답',
  queued_processing: '대기',
  completed: '완료',
  failed_held: '보류',
}

function bucketTone(key: InquirySummaryBucketKey, count: number, active: boolean): string {
  if (active) {
    switch (key) {
      case 'unanswered':
        return 'bg-amber-600 text-white ring-2 ring-amber-700 font-semibold'
      case 'queued_processing':
        return 'bg-indigo-600 text-white ring-2 ring-indigo-700 font-semibold'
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
    case 'unanswered':
      return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100'
    case 'queued_processing':
      return 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100'
    case 'completed':
      return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100'
    case 'failed_held':
      return 'bg-rose-50 text-rose-800 ring-1 ring-rose-200 hover:bg-rose-100'
  }
}

function bucketSubHint(key: InquirySummaryBucketKey, counts: InquirySummaryCounts): string | null {
  if (key === 'unanswered' && counts.drafted > 0) {
    return `초안 ${counts.drafted}`
  }
  if (key === 'queued_processing' && counts.queued_processing > 0) {
    return `대기 ${counts.approved} · 처리 ${counts.processing}`
  }
  if (key === 'failed_held' && counts.failed_held > 0) {
    return `보류 ${counts.held} · 실패 ${counts.failed}`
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
    bucketKey === 'unanswered'
    && (selectedReplyStatus === 'pending' || selectedReplyStatus === 'drafted')
  ) {
    return true
  }
  if (
    bucketKey === 'queued_processing'
    && (selectedReplyStatus === 'approved' || selectedReplyStatus === 'processing')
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

function getActiveCount(counts: InquirySummaryCounts): number {
  return counts.unanswered + counts.queued_processing + counts.failed_held
}

function hasPendingWork(counts: InquirySummaryCounts): boolean {
  return getActiveCount(counts) > 0
}

export function InquiryMarketplaceSummary({
  summary,
  basePath = '/cs/inquiries',
  selectedMarketplace,
  selectedReplyStatus,
  search,
  workstream,
  sort,
  pageSize,
  hasActiveFilters,
  onBeforeNavigate,
}: InquiryMarketplaceSummaryProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [showQuietMalls, setShowQuietMalls] = useState(false)

  const isDefaultActiveView = !selectedReplyStatus || selectedReplyStatus === 'active'
  const isAllView = selectedReplyStatus === 'all'
  const isCompletedView = selectedReplyStatus === 'completed'
  const showCompletedHistory = isCompletedInquiryFilter(selectedReplyStatus)
  const visibleBuckets = showCompletedHistory
    ? INQUIRY_SUMMARY_BUCKETS
    : ACTIVE_INQUIRY_SUMMARY_BUCKETS
  const activeTotal = getActiveCount(summary.totals)

  const buildCellHref = (marketplace: string, replyStatus: InquiryReplyStatusFilterValue | '') => {
    const sp = new URLSearchParams()
    if (workstream && workstream !== 'all') sp.set('workstream', workstream)
    if (marketplace) sp.set('marketplace', marketplace)
    if (replyStatus && replyStatus !== 'active') sp.set('replyStatus', replyStatus)
    if (sort && sort !== 'open_first') sp.set('sort', sort)
    if (search.trim()) sp.set('search', search.trim())
    if (pageSize && pageSize !== DEFAULT_INQUIRY_PAGE_SIZE) sp.set('pageSize', String(pageSize))
    sp.set('page', '1')
    return `${basePath}?${sp.toString()}`
  }

  const { priorityRows, quietRows } = useMemo(() => {
    const priority: InquiryMarketplaceSummaryRow[] = []
    const quiet: InquiryMarketplaceSummaryRow[] = []

    for (const row of summary.rows) {
      const isPrimary = showCompletedHistory
        ? (isCompletedView
            ? row.counts.completed > 0 || row.marketplaceId === selectedMarketplace
            : row.counts.total > 0 || row.marketplaceId === selectedMarketplace)
        : hasPendingWork(row.counts) || row.marketplaceId === selectedMarketplace
      if (isPrimary) {
        priority.push(row)
      } else if (showCompletedHistory) {
        quiet.push(row)
      }
    }

    priority.sort((a, b) => {
      if (isCompletedView) {
        const completedDiff = b.counts.completed - a.counts.completed
        if (completedDiff !== 0) return completedDiff
      } else {
        const urgentDiff =
          (b.counts.unanswered + b.counts.failed_held) - (a.counts.unanswered + a.counts.failed_held)
        if (urgentDiff !== 0) return urgentDiff
        const queueDiff = b.counts.queued_processing - a.counts.queued_processing
        if (queueDiff !== 0) return queueDiff
      }
      const totalDiff = showCompletedHistory
        ? b.counts.total - a.counts.total
        : getActiveCount(b.counts) - getActiveCount(a.counts)
      if (totalDiff !== 0) return totalDiff
      return a.marketplaceName.localeCompare(b.marketplaceName, 'ko-KR')
    })

    quiet.sort((a, b) => {
      const totalDiff = b.counts.total - a.counts.total
      if (totalDiff !== 0) return totalDiff
      return a.marketplaceName.localeCompare(b.marketplaceName, 'ko-KR')
    })

    return { priorityRows: priority, quietRows: quiet }
  }, [summary.rows, selectedMarketplace, isCompletedView, showCompletedHistory])

  const allQuietMode = showCompletedHistory && priorityRows.length === 0 && quietRows.length > 0
  const visibleRows = allQuietMode
    ? quietRows
    : showCompletedHistory && showQuietMalls
      ? [...priorityRows, ...quietRows]
      : priorityRows
  const hasFoldableQuietRows = showCompletedHistory && !allQuietMode && quietRows.length > 0
  const visibleMallCount = showCompletedHistory ? summary.rows.length : priorityRows.length

  const renderMarketplaceCard = (row: InquiryMarketplaceSummaryRow) => {
    const mallActiveCount = getActiveCount(row.counts)
    const mallClickReplyStatus: InquiryReplyStatusFilterValue =
      isAllView || isCompletedView ? selectedReplyStatus : 'active'
    const mallHeaderActive =
      selectedMarketplace === row.marketplaceId && (isDefaultActiveView || isAllView)
    const mallSelected = selectedMarketplace === row.marketplaceId
    const isActionable = hasPendingWork(row.counts)
    const headerCount = isAllView
      ? row.counts.total
      : isCompletedView
        ? row.counts.completed
        : mallActiveCount
    const headerModeLabel = isAllView ? '전체' : isCompletedView ? '쇼핑몰 등록완료' : '진행·미답변'

    return (
      <div
        key={row.marketplaceId}
        className={`rounded border px-2 py-1.5 transition ${
          mallSelected
            ? 'border-gray-900 bg-slate-50/80 ring-1 ring-gray-900/15'
            : isActionable
              ? 'border-gray-200 bg-white hover:border-gray-300'
              : 'border-gray-200/80 bg-gray-50/60 hover:border-gray-300'
        }`}
      >
        <div className="mb-1 flex items-center justify-between gap-1">
          <Link
            href={buildCellHref(row.marketplaceId, mallClickReplyStatus)}
            onClick={onBeforeNavigate}
            aria-current={mallHeaderActive ? 'true' : undefined}
            aria-label={`${row.marketplaceName} ${headerModeLabel} ${headerCount}건`}
            title={
              showCompletedHistory
                ? `${row.marketplaceName} (${row.marketplaceId}) · 진행 ${mallActiveCount.toLocaleString('ko-KR')}건 / 완료 ${row.counts.completed.toLocaleString('ko-KR')}건 / 전체 ${row.counts.total.toLocaleString('ko-KR')}건`
                : `${row.marketplaceName} (${row.marketplaceId}) · 진행·미답변 ${mallActiveCount.toLocaleString('ko-KR')}건`
            }
            className={`flex min-w-0 flex-1 items-center justify-between gap-1 rounded px-1 py-0.5 text-xs transition ${
              mallHeaderActive
                ? 'bg-gray-900 font-semibold text-white'
                : 'font-semibold text-gray-900 hover:bg-gray-100'
            }`}
          >
            <span className="truncate">{row.marketplaceName}</span>
            <span
              className={`shrink-0 text-[11px] tabular-nums ${
                mallHeaderActive ? 'text-gray-200' : 'text-gray-500'
              }`}
            >
              {headerCount.toLocaleString('ko-KR')}
            </span>
          </Link>
        </div>

        <div className={`grid gap-1 ${showCompletedHistory ? 'grid-cols-4' : 'grid-cols-3'}`}>
          {visibleBuckets.map((bucket) => {
            const count = row.counts[bucket.key]
            const active = isBucketActive(
              selectedMarketplace,
              selectedReplyStatus,
              row.marketplaceId,
              bucket.key,
            )
            const subHint = bucketSubHint(bucket.key, row.counts)
            return (
              <Link
                key={bucket.key}
                href={buildCellHref(row.marketplaceId, bucket.key)}
                onClick={onBeforeNavigate}
                aria-label={`${row.marketplaceName} ${bucket.label} ${count}건`}
                aria-current={active ? 'true' : undefined}
                title={
                  subHint
                    ? `${row.marketplaceName} · ${bucket.label} (${subHint})`
                    : `${row.marketplaceName} · ${bucket.label}`
                }
                className={`flex flex-col items-center justify-center rounded px-1 py-0.5 leading-tight transition ${bucketTone(
                  bucket.key,
                  count,
                  active,
                )}`}
              >
                <span className="text-[10px] leading-none opacity-80">
                  {SHORT_BUCKET_LABELS[bucket.key]}
                </span>
                <span className="mt-0.5 text-[11px] font-semibold leading-none tabular-nums">
                  {count.toLocaleString('ko-KR')}
                </span>
              </Link>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <section
      aria-label="쇼핑몰별 문의 건수 요약"
      className="rounded-md border border-gray-200 bg-white"
    >
      {/* Top Single-Line Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 className="whitespace-nowrap text-xs font-semibold text-gray-800">
            쇼핑몰별 문의 현황
          </h2>
          <Link
            href={buildCellHref('', 'active')}
            onClick={onBeforeNavigate}
            aria-label={`진행·미답변 합계 ${activeTotal}건`}
            aria-current={!selectedMarketplace && isDefaultActiveView ? 'true' : undefined}
            title="완료된 문의를 숨기고 처리·진행이 필요한 활성 문의만 봅니다."
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold tabular-nums transition ${
              !selectedMarketplace && isDefaultActiveView
                ? 'bg-gray-900 text-white ring-1 ring-gray-900'
                : 'bg-slate-100 text-gray-900 ring-1 ring-slate-200 hover:bg-slate-200/80'
            }`}
          >
            진행·미답변 {activeTotal.toLocaleString('ko-KR')}
          </Link>

          <div className="flex flex-wrap items-center gap-1">
            {visibleBuckets.map((bucket) => {
              const count = summary.totals[bucket.key]
              const active = isBucketActive(
                selectedMarketplace,
                selectedReplyStatus,
                '',
                bucket.key,
              )
              const subHint = bucketSubHint(bucket.key, summary.totals)
              return (
                <Link
                  key={bucket.key}
                  href={buildCellHref('', bucket.key)}
                  onClick={onBeforeNavigate}
                  aria-label={`전체 합계 ${bucket.label} ${count}건`}
                  aria-current={active ? 'true' : undefined}
                  title={subHint ? `${bucket.label} (${subHint})` : `전체 합계 · ${bucket.label}`}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium tabular-nums transition ${bucketTone(
                    bucket.key,
                    count,
                    active,
                  )}`}
                >
                  <span>{bucket.label}</span>
                  <span className="font-semibold">{count.toLocaleString('ko-KR')}</span>
                  {bucket.key === 'unanswered' && summary.totals.drafted > 0 && (
                    <span className="hidden text-[10px] opacity-80 xl:inline">
                      (초안 {summary.totals.drafted})
                    </span>
                  )}
                </Link>
              )
            })}
          </div>

          {showCompletedHistory && (
            <Link
              href={buildCellHref(selectedMarketplace, isAllView ? 'completed' : 'all')}
              onClick={onBeforeNavigate}
              aria-label={`완료 포함 전체 ${summary.totals.total}건`}
              aria-current={isAllView ? 'true' : undefined}
              title={
                isAllView
                  ? '완료된 문의만 따로 봅니다.'
                  : '미완료 문의와 완료 내역을 함께 봅니다.'
              }
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium tabular-nums transition ${
                isAllView
                  ? 'bg-slate-800 text-white ring-1 ring-slate-900 font-semibold'
                  : 'bg-white text-gray-700 ring-1 ring-gray-300 hover:bg-gray-100 hover:text-gray-900'
              }`}
            >
              완료 포함(전체 {summary.totals.total.toLocaleString('ko-KR')})
            </Link>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Link
            href={buildCellHref(selectedMarketplace, showCompletedHistory ? 'active' : 'completed')}
            onClick={onBeforeNavigate}
            aria-pressed={showCompletedHistory}
            data-testid="toggle-completed-history"
            title={
              showCompletedHistory
                ? '완료 내역을 숨기고 지금 처리할 미완료 문의만 봅니다.'
                : '과거에 답변 완료된 문의 내역을 확인합니다.'
            }
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ring-1 transition ${
              showCompletedHistory
                ? 'bg-emerald-700 text-white ring-emerald-700 hover:bg-emerald-800'
                : 'bg-white text-gray-500 ring-gray-200 hover:bg-gray-50 hover:text-gray-800'
            }`}
          >
            완료 내역 보기
          </Link>
          <Link
            href={basePath}
            onClick={onBeforeNavigate}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ring-1 transition ${
              hasActiveFilters
                ? 'bg-gray-900 text-white ring-gray-900 hover:bg-gray-800'
                : 'bg-gray-50 text-gray-500 ring-gray-200 hover:bg-gray-100 hover:text-gray-800'
            }`}
          >
            <RotateCcw className="h-3 w-3" />
            전체 초기화
          </Link>
          {visibleMallCount > 0 && (
            <button
              type="button"
              onClick={() => setCollapsed((prev) => !prev)}
              aria-expanded={!collapsed}
              aria-controls="inquiry-marketplace-grid"
              className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-gray-700 ring-1 ring-gray-200 transition hover:bg-gray-50"
            >
              {collapsed ? (
                <>
                  <span>쇼핑몰별 현황 펼치기 ({visibleMallCount})</span>
                  <ChevronDown className="h-3 w-3" />
                </>
              ) : (
                <>
                  <span>쇼핑몰별 현황 접기</span>
                  <ChevronUp className="h-3 w-3" />
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Compact Responsive Multi-Column Marketplace Grid */}
      {!collapsed && visibleRows.length > 0 && (
        <div
          id="inquiry-marketplace-grid"
          className="max-h-44 overflow-y-auto border-t border-gray-100 bg-slate-50/40 px-2.5 py-2"
        >
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
            {visibleRows.map(renderMarketplaceCard)}
          </div>

          {hasFoldableQuietRows && (
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-1.5">
              <button
                type="button"
                onClick={() => setShowQuietMalls((prev) => !prev)}
                aria-expanded={showQuietMalls}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-gray-600 ring-1 ring-gray-200 bg-white transition hover:bg-gray-50 hover:text-gray-900"
              >
                {showQuietMalls ? (
                  <>
                    <ChevronUp className="h-3 w-3" />
                    <span>{isCompletedView ? '완료 없음' : '완료'} 몰 {quietRows.length}개 접기</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3 w-3" />
                    <span>{isCompletedView ? '완료 없음' : '완료'} 몰 {quietRows.length}개 더보기</span>
                  </>
                )}
              </button>
              {!showQuietMalls && (
                <span className="truncate text-[11px] text-gray-400">
                  {quietRows
                    .slice(0, 6)
                    .map((row) => `${row.marketplaceName}(${row.counts.total})`)
                    .join(' · ')}
                  {quietRows.length > 6 ? ` 외 ${quietRows.length - 6}개` : ''}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
