'use client'

import { useCallback, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  computeSettlementSummary,
  formatKrwCompact,
  formatKrwFull,
  shiftYearMonth,
  type SettlementCalendarEntryDto,
  type SettlementCalendarPageData,
  type SettlementPlatformRuleDto,
} from '@/lib/analytics/settlement-calendar-types'
import { CreateEntryModal, EntryDetailModal, RuleEditorModal } from './settlement-modals'

type ViewMode = 'calendar' | 'list' | 'rules'
type QuickFilter = 'all' | 'action_required' | 'unconfirmed'
type RuleFilter = 'all' | 'requires_app' | 'manual_invoice' | 'auto_invoice'

function formatYmd(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

function getInvoiceTagLabel(method: string): string | null {
  const m = method.trim()
  if (!m || m === '자동발행') return null
  if (m === '자체시스템') return '자체'
  return m
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return `${y}년 ${m}월`
}

export function SettlementCalendar({
  initialData,
  canEdit,
}: {
  initialData: SettlementCalendarPageData
  canEdit: boolean
}) {
  const [month, setMonth] = useState(initialData.month)
  const [entries, setEntries] = useState<SettlementCalendarEntryDto[]>(initialData.entries)
  const [rules, setRules] = useState<SettlementPlatformRuleDto[]>(initialData.rules)
  const [viewMode, setViewMode] = useState<ViewMode>('calendar')
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all')
  const [loadingMonth, setLoadingMonth] = useState(false)
  const [saving, setSaving] = useState(false)
  const [generatingProjection, setGeneratingProjection] = useState(false)

  // Modals & mobile selected date
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null)
  const [selectedDate, setSelectedDate] = useState<string | null>(() => {
    const firstWithEntries = initialData.entries[0]?.payoutDate ?? null
    return initialData.entries.some((e) => e.payoutDate === initialData.todayYmd)
      ? initialData.todayYmd
      : firstWithEntries
  })
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [editingRule, setEditingRule] = useState<SettlementPlatformRuleDto | null | undefined>(
    undefined,
  )

  // Rules guide search & filter
  const [ruleSearch, setRuleSearch] = useState('')
  const [ruleFilter, setRuleFilter] = useState<RuleFilter>('all')

  const todayYmd = initialData.todayYmd
  const summary = useMemo(
    () => computeSettlementSummary(month, entries, todayYmd),
    [month, entries, todayYmd],
  )

  const selectedEntry = useMemo(
    () => (selectedEntryId ? entries.find((e) => e.id === selectedEntryId) ?? null : null),
    [entries, selectedEntryId],
  )

  const filteredEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (quickFilter === 'action_required') return entry.needsAction
      if (quickFilter === 'unconfirmed') return entry.depositStatus !== 'confirmed'
      return true
    })
  }, [entries, quickFilter])

  const entriesByDate = useMemo(() => {
    const map: Record<string, SettlementCalendarEntryDto[]> = {}
    for (const entry of filteredEntries) {
      ;(map[entry.payoutDate] ||= []).push(entry)
    }
    return map
  }, [filteredEntries])

  const calendarDays = useMemo(() => {
    const [year, monthVal] = month.split('-').map(Number)
    const first = new Date(year, monthVal - 1, 1)
    const mondayOffset = (first.getDay() + 6) % 7
    const start = new Date(year, monthVal - 1, 1 - mondayOffset)
    const lastDay = new Date(year, monthVal, 0).getDate()
    const totalCells = mondayOffset + lastDay > 35 ? 42 : 35
    return Array.from({ length: totalCells }, (_, idx) => {
      const dt = new Date(start)
      dt.setDate(start.getDate() + idx)
      return dt
    })
  }, [month])

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase()
    return rules.filter((rule) => {
      if (ruleFilter === 'requires_app' && !rule.requiresApplication) return false
      if (ruleFilter === 'manual_invoice' && !rule.requiresManualInvoice) return false
      if (ruleFilter === 'auto_invoice' && rule.requiresManualInvoice) return false
      if (!q) return true
      return (
        rule.platformName.toLowerCase().includes(q) ||
        rule.platformCode.toLowerCase().includes(q) ||
        (rule.payoutBasis ?? '').toLowerCase().includes(q) ||
        rule.invoiceMethod.toLowerCase().includes(q) ||
        (rule.businessRegNo ?? '').includes(q)
      )
    })
  }, [rules, ruleSearch, ruleFilter])

  const fetchMonthData = useCallback(async (targetMonth: string) => {
    setLoadingMonth(true)
    try {
      const res = await fetch(`/api/analytics/settlements?month=${encodeURIComponent(targetMonth)}`, {
        cache: 'no-store',
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '정산 캘린더를 불러오지 못했습니다.')
        return
      }
      setMonth(targetMonth)
      const nextEntries: SettlementCalendarEntryDto[] = Array.isArray(json.entries) ? json.entries : []
      setEntries(nextEntries)
      setSelectedDate(nextEntries[0]?.payoutDate ?? null)
      if (Array.isArray(json.rules)) setRules(json.rules)
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        url.searchParams.set('month', targetMonth)
        window.history.replaceState({}, '', url.toString())
      }
    } catch {
      toast.error('네트워크 오류로 정산 캘린더를 불러오지 못했습니다.')
    } finally {
      setLoadingMonth(false)
    }
  }, [])

  async function handleQuickToggle(
    entry: SettlementCalendarEntryDto,
    patch: Record<string, unknown>,
    successMsg: string,
  ) {
    setSaving(true)
    try {
      const res = await fetch('/api/analytics/settlements', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: entry.id, ...patch }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '상태를 변경하지 못했습니다.')
        return
      }
      if (json.entry) {
        setEntries((prev) => prev.map((e) => (e.id === entry.id ? json.entry : e)))
      }
      toast.success(successMsg)
    } catch {
      toast.error('네트워크 오류로 저장하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveEdit(entryId: string, patch: Record<string, unknown>) {
    setSaving(true)
    try {
      const res = await fetch('/api/analytics/settlements', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: entryId, ...patch }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '정산 일정을 수정하지 못했습니다.')
        return
      }
      if (json.entry) {
        setEntries((prev) =>
          prev
            .map((e) => (e.id === entryId ? json.entry : e))
            .filter((e) => e.payoutDate.startsWith(`${month}-`)),
        )
      }
      setSelectedEntryId(null)
      toast.success('정산 일정을 저장했습니다.')
    } catch {
      toast.error('네트워크 오류로 수정하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteEntry(entryId: string) {
    setSaving(true)
    try {
      const res = await fetch(`/api/analytics/settlements?id=${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '정산 일정을 삭제하지 못했습니다.')
        return
      }
      setEntries((prev) => prev.filter((e) => e.id !== entryId))
      setSelectedEntryId(null)
      toast.success('정산 일정을 삭제했습니다.')
    } catch {
      toast.error('네트워크 오류로 삭제하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  async function handleCreateEntry(payload: Record<string, unknown>) {
    setSaving(true)
    try {
      const res = await fetch('/api/analytics/settlements', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '정산 일정을 등록하지 못했습니다.')
        return
      }
      const created = Array.isArray(json.entries) ? json.entries[0] : null
      if (created && String(created.payoutDate).startsWith(`${month}-`)) {
        setEntries((prev) =>
          [...prev, created].sort((a, b) => a.payoutDate.localeCompare(b.payoutDate)),
        )
      } else if (created) {
        await fetchMonthData(String(created.payoutDate).slice(0, 7))
      }
      setShowCreateModal(false)
      toast.success('정산 일정을 추가했습니다.')
    } catch {
      toast.error('네트워크 오류로 등록하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveRule(payload: Record<string, unknown>) {
    setSaving(true)
    try {
      const res = await fetch('/api/analytics/settlements', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '플랫폼 정산 규칙을 저장하지 못했습니다.')
        return
      }
      if (json.rule) {
        setRules((prev) => {
          const exists = prev.some((r) => r.platformCode === json.rule.platformCode)
          if (exists) {
            return prev.map((r) => (r.platformCode === json.rule.platformCode ? json.rule : r))
          }
          return [...prev, json.rule]
        })
      }
      setEditingRule(undefined)
      toast.success('플랫폼 정산 규칙을 저장했습니다.')
    } catch {
      toast.error('네트워크 오류로 규칙을 저장하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  async function handleGenerateProjection() {
    setGeneratingProjection(true)
    try {
      const res = await fetch('/api/analytics/settlements', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_projection',
          targetMonth: month,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        toast.error(json?.error || '예상 정산 스케줄을 생성하지 못했습니다.')
        return
      }
      toast.success(
        `${json.sourceMonth} 매출보고(${json.snapshotKey}) 기준 ${json.projectedCount}건(${formatKrwCompact(json.projectedTotalKrw)}) 예상정산을 반영했습니다.`,
      )
      await fetchMonthData(month)
    } catch {
      toast.error('네트워크 오류로 예상 정산 스케줄을 생성하지 못했습니다.')
    } finally {
      setGeneratingProjection(false)
    }
  }

  const [, currentMonthNum] = month.split('-').map(Number)
  const selectedDateEntries = useMemo(
    () => (selectedDate ? entriesByDate[selectedDate] ?? [] : []),
    [entriesByDate, selectedDate],
  )

  return (
    <div className="min-w-0 max-w-full space-y-4 overflow-x-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CalendarDays className="h-5 w-5 text-primary" />
          <h1 className="text-lg font-semibold tracking-tight sm:text-xl">정산 캘린더</h1>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {formatMonthLabel(month)} · {summary.totalCount}건
          </span>
        </div>
        {canEdit && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={generatingProjection || loadingMonth}
            onClick={handleGenerateProjection}
            title="전월 마감 매출보고의 예상정산금으로 당월 예상 스케줄을 생성/갱신합니다"
          >
            <Sparkles className="mr-1.5 h-3.5 w-3.5 text-indigo-600" />
            {generatingProjection ? '예상정산 생성 중...' : '전월 매출보고로 예상정산 생성'}
          </Button>
        )}
      </div>

      {/* 4 Core Cash-Flow KPI Cards (2x2 on 390px mobile, 4-col on desktop) */}
      <section
        aria-label="정산 자금 흐름 KPI"
        className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
      >
        {/* KPI 1: Monthly Total (Actual + Projected breakdown) */}
        <div className="min-w-0 rounded-xl border bg-card p-3 shadow-xs sm:p-4">
          <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-muted-foreground sm:text-xs">
            <span className="truncate">선택 월 총 입금(예정) 합계</span>
            <Wallet className="h-3.5 w-3.5 shrink-0 text-primary sm:h-4 sm:w-4" />
          </div>
          <div className="mt-1.5 truncate text-base font-bold tracking-tight tabular-nums sm:mt-2 sm:text-2xl">
            {formatKrwFull(summary.totalAmountKrw)}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums sm:mt-2 sm:text-xs">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              실정산 <b className="text-foreground">{formatKrwCompact(summary.actualAmountKrw)}</b> (
              {summary.actualCount}건)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-indigo-500" />
              예상 <b className="text-foreground">{formatKrwCompact(summary.projectedAmountKrw)}</b> (
              {summary.projectedCount}건)
            </span>
          </div>
        </div>

        {/* KPI 2: This Week Scheduled Payout */}
        <div className="min-w-0 rounded-xl border bg-card p-3 shadow-xs sm:p-4">
          <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-muted-foreground sm:text-xs">
            <span className="truncate">이번 주 입금 예정액</span>
            <Clock className="h-3.5 w-3.5 shrink-0 text-blue-600 sm:h-4 sm:w-4" />
          </div>
          <div className="mt-1.5 truncate text-base font-bold tracking-tight text-blue-700 tabular-nums sm:mt-2 sm:text-2xl dark:text-blue-400">
            {formatKrwFull(summary.thisWeekAmountKrw)}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground tabular-nums sm:mt-2 sm:text-xs">
            <span>
              {summary.thisWeekRange.start.slice(5)} ~ {summary.thisWeekRange.end.slice(5)}
            </span>
            <span>
              <b className="text-foreground">{summary.thisWeekCount}건</b> 입금 예정
            </span>
          </div>
        </div>

        {/* KPI 3: Action Required (Clickable Filter Card!) */}
        <button
          type="button"
          onClick={() => {
            setQuickFilter((prev) => (prev === 'action_required' ? 'all' : 'action_required'))
            if (viewMode === 'rules') setViewMode('calendar')
          }}
          className={`min-w-0 rounded-xl border p-3 text-left shadow-xs transition-all sm:p-4 ${
            quickFilter === 'action_required'
              ? 'border-amber-500 bg-amber-50/90 ring-2 ring-amber-400/50 dark:bg-amber-950/40'
              : summary.actionRequiredCount > 0
                ? 'border-amber-300 bg-amber-50/40 hover:border-amber-400 dark:border-amber-800 dark:bg-amber-950/20'
                : 'bg-card hover:bg-muted/30'
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-amber-800 sm:text-xs dark:text-amber-300">
            <span className="line-clamp-1">🚨 정산신청 · 세금계산서 직접 발행 필요</span>
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 sm:h-4 sm:w-4" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-1.5 sm:mt-2 sm:gap-2">
            <span className="text-base font-bold tracking-tight text-amber-900 tabular-nums sm:text-2xl dark:text-amber-200">
              {summary.actionRequiredCount}건
            </span>
            <span className="text-xs font-semibold text-amber-700 tabular-nums sm:text-sm dark:text-amber-300">
              {formatKrwCompact(summary.actionRequiredAmountKrw)}
            </span>
          </div>
          <div className="mt-1.5 line-clamp-1 text-[11px] text-amber-800/80 sm:mt-2 sm:text-xs dark:text-amber-300/80">
            {quickFilter === 'action_required'
              ? '필터 적용 중 · 클릭하여 전체 보기'
              : '클릭 시 미발행·미신청 건만 즉시 필터'}
          </div>
        </button>

        {/* KPI 4: Deposit Confirmed vs Unconfirmed Balance */}
        <div className="min-w-0 rounded-xl border bg-card p-3 shadow-xs sm:p-4">
          <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-muted-foreground sm:text-xs">
            <span className="truncate">입금확인 완료 / 미확인 잔액</span>
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 sm:h-4 sm:w-4" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-1 sm:mt-2 sm:gap-2">
            <span className="text-base font-bold tracking-tight text-emerald-700 tabular-nums sm:text-2xl dark:text-emerald-400">
              {summary.confirmationRate.toFixed(1)}%
            </span>
            <span className="text-[11px] text-muted-foreground tabular-nums sm:text-xs">
              미확인 <b className="text-foreground">{formatKrwCompact(summary.unconfirmedAmountKrw)}</b>
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${Math.min(100, summary.confirmationRate)}%` }}
            />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground tabular-nums sm:text-[11px]">
            <span>완료 {formatKrwCompact(summary.confirmedAmountKrw)} ({summary.confirmedCount}건)</span>
            <span>대기 {summary.unconfirmedCount}건</span>
          </div>
        </div>
      </section>

      {/* Minimal 1-Line Responsive Top Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-2.5 py-2 shadow-xs sm:px-3">
        {/* Left: Month Navigation */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded-md border bg-background">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              disabled={loadingMonth}
              onClick={() => fetchMonthData(shiftYearMonth(month, -1))}
              title="이전 달"
              aria-label="이전 달"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="min-w-[88px] px-2 text-center text-sm font-semibold tabular-nums">
              {formatMonthLabel(month)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              disabled={loadingMonth}
              onClick={() => fetchMonthData(shiftYearMonth(month, 1))}
              title="다음 달"
              aria-label="다음 달"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={loadingMonth}
              onClick={() => fetchMonthData('2026-12')}
              className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                month === '2026-12'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted'
              }`}
            >
              2026년 12월
            </button>
            <button
              type="button"
              disabled={loadingMonth}
              onClick={() => fetchMonthData('2027-01')}
              className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                month === '2027-01'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted'
              }`}
            >
              2027년 1월
            </button>
          </div>

          {loadingMonth && <RefreshCw className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </div>

        {/* Center: Compact Filter Toggle */}
        <div
          role="group"
          aria-label="정산 항목 필터"
          className="flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-0.5 text-xs"
        >
          {(
            [
              ['all', '전체'],
              ['action_required', `정산신청·계산서 필요만 (${summary.actionRequiredCount})`],
              ['unconfirmed', `미입금만 (${summary.unconfirmedCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setQuickFilter(key)}
              className={`rounded px-2 py-1 font-medium transition-colors sm:px-2.5 ${
                quickFilter === key
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Right: View Switcher + Add Button */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="tablist"
            aria-label="정산 캘린더 보기 방식"
            className="flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'calendar'}
              onClick={() => setViewMode('calendar')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors sm:px-2.5 ${
                viewMode === 'calendar'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" />
              캘린더 뷰
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors sm:px-2.5 ${
                viewMode === 'list'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              리스트 뷰
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'rules'}
              onClick={() => setViewMode('rules')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors sm:px-2.5 ${
                viewMode === 'rules'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              플랫폼별 정산규칙 가이드 ({rules.length})
            </button>
          </div>

          {canEdit && (
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() => setShowCreateModal(true)}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              정산 일정 추가
            </Button>
          )}
        </div>
      </div>

      {/* VIEW 1: Monthly Settlement Calendar Grid */}
      {viewMode === 'calendar' && (
        <section
          aria-label="월간 정산 캘린더 그리드"
          className="overflow-hidden rounded-xl border bg-card shadow-xs"
        >
          {/* Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-4 py-2 text-[11px] text-muted-foreground">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/80" />
                실정산 (다우/확정)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-indigo-500 bg-indigo-100" />
                예상·확인대기 (전월 매출보고 기준)
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold text-amber-800">
                  신청필수
                </span>
                <span className="rounded bg-rose-100 px-1 py-0.5 text-[10px] font-semibold text-rose-700">
                  위하고·홈택스·팝빌
                </span>
                수동 조치 필요
              </span>
            </div>
            <span>칩을 클릭하면 계산서 발행·입금확인 체크 및 파트너센터 이동이 가능합니다</span>
          </div>

          {/* Weekday Header */}
          <div className="grid grid-cols-7 border-b bg-muted/40 text-center text-xs font-medium text-muted-foreground">
            {['월', '화', '수', '목', '금', '토', '일'].map((label, idx) => (
              <div
                key={label}
                className={`border-r py-2 last:border-r-0 ${
                  idx === 5 ? 'text-blue-600' : idx === 6 ? 'text-rose-600' : ''
                }`}
              >
                {label}
              </div>
            ))}
          </div>

          {/* Date Cells */}
          <div className="grid grid-cols-7">
            {calendarDays.map((day) => {
              const ymd = formatYmd(day)
              const isCurrentMonth = day.getMonth() + 1 === currentMonthNum
              const isToday = ymd === todayYmd
              const isSelectedDay = selectedDate === ymd
              const dow = day.getDay()
              const isWeekend = dow === 0 || dow === 6
              const dayEntries = entriesByDate[ymd] ?? []
              const dayTotal = dayEntries.reduce((sum, e) => sum + e.effectiveAmount, 0)
              const hasActionRequired = dayEntries.some((e) => e.needsAction)

              return (
                <div
                  key={ymd}
                  data-date={ymd}
                  onClick={() => setSelectedDate(ymd)}
                  className={`min-h-[68px] min-w-0 cursor-pointer border-b border-r p-1 transition-colors last:border-r-0 sm:min-h-[124px] sm:cursor-default sm:p-1.5 ${
                    !isCurrentMonth
                      ? 'bg-muted/25 text-muted-foreground/60'
                      : isWeekend
                        ? 'bg-muted/10'
                        : 'bg-background'
                  } ${
                    isSelectedDay
                      ? 'bg-primary/5 ring-2 ring-inset ring-primary sm:bg-transparent sm:ring-0'
                      : ''
                  } ${isToday ? 'ring-2 ring-inset ring-primary/70' : ''}`}
                >
                  {/* Cell Header: Date Number + Daily Payout Sum Badge */}
                  <div className="mb-1 flex items-center justify-between gap-0.5 sm:mb-1.5 sm:gap-1">
                    <span
                      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold tabular-nums sm:text-xs ${
                        isToday
                          ? 'bg-primary text-primary-foreground'
                          : dow === 0
                            ? 'text-rose-600'
                            : dow === 6
                              ? 'text-blue-600'
                              : 'text-foreground'
                      }`}
                    >
                      {day.getDate()}
                    </span>

                    {dayEntries.length > 0 && (
                      <span
                        title={`일별 입금 합계: ${formatKrwFull(dayTotal)} (${dayEntries.length}건)`}
                        className="hidden rounded-full bg-emerald-600/10 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 tabular-nums sm:inline-block dark:bg-emerald-500/20 dark:text-emerald-300"
                      >
                        {dayTotal >= 0 ? '+' : ''}
                        {formatKrwCompact(dayTotal)}
                      </span>
                    )}
                  </div>

                  {/* Mobile Compact Indicator (< 640px) — avoids horizontal overflow on 390px iPhone */}
                  {dayEntries.length > 0 && (
                    <div className="space-y-0.5 sm:hidden">
                      <div className="truncate rounded bg-emerald-600/10 px-1 py-0.5 text-center text-[9px] font-bold text-emerald-700 tabular-nums dark:text-emerald-300">
                        {formatKrwCompact(dayTotal).replace('만원', '만')}
                      </div>
                      <div className="flex items-center justify-center gap-0.5 text-[9px] text-muted-foreground tabular-nums">
                        <span>{dayEntries.length}건</span>
                        {hasActionRequired && (
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="조치 필요" />
                        )}
                      </div>
                    </div>
                  )}

                  {/* Desktop/Tablet Rich Platform Payout Chips (>= 640px) */}
                  <div className="hidden space-y-1 sm:block">
                    {dayEntries.map((entry) => {
                      const invoiceTag = getInvoiceTagLabel(entry.invoiceMethod)
                      const isConfirmed = entry.depositStatus === 'confirmed'
                      const isProjected = entry.recordType === 'projected'

                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedEntryId(entry.id)
                          }}
                          className={`group block w-full rounded-md border px-1.5 py-1 text-left transition-all hover:shadow-xs ${
                            isConfirmed
                              ? 'border-emerald-300 bg-emerald-50/80 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100'
                              : isProjected
                                ? 'border-dashed border-indigo-300 bg-indigo-50/60 text-indigo-950 hover:border-indigo-400 dark:border-indigo-800 dark:bg-indigo-950/30 dark:text-indigo-100'
                                : 'border-slate-200 bg-slate-50/90 text-slate-900 hover:border-primary/50 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-100'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-[11px] font-semibold">
                              {entry.platformName}
                            </span>
                            {isConfirmed ? (
                              <CheckCircle2
                                className="h-3 w-3 shrink-0 text-emerald-600"
                                aria-label="입금완료"
                              />
                            ) : (
                              <span
                                className={`shrink-0 rounded px-1 text-[9px] font-medium ${
                                  isProjected
                                    ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-300'
                                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300'
                                }`}
                              >
                                {isProjected ? '예상' : '실정산'}
                              </span>
                            )}
                          </div>

                          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1">
                            <span className="text-[11px] font-bold tabular-nums">
                              {formatKrwCompact(entry.effectiveAmount)}
                            </span>
                            <div className="flex flex-wrap items-center gap-0.5">
                              {entry.requiresApplication && entry.applicationStatus === 'pending' && (
                                <span className="rounded bg-amber-100 px-1 py-0 text-[9px] font-semibold text-amber-800 dark:bg-amber-900/80 dark:text-amber-200">
                                  신청필수
                                </span>
                              )}
                              {invoiceTag && (
                                <span
                                  className={`rounded px-1 py-0 text-[9px] font-semibold ${
                                    entry.invoiceStatus === 'issued'
                                      ? 'bg-slate-200/80 text-slate-600 line-through dark:bg-slate-800 dark:text-slate-400'
                                      : 'bg-rose-100 text-rose-700 dark:bg-rose-900/70 dark:text-rose-200'
                                  }`}
                                >
                                  {invoiceTag}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Mobile Selected-Date Detail Cards Panel (visible directly under calendar on mobile 390px) */}
          <div
            aria-label="선택 날짜 정산 상세"
            className="border-t bg-muted/15 p-3 sm:hidden"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-foreground">
                {selectedDate ? `${selectedDate} 정산 예정 상세` : '날짜를 터치하여 정산 상세 확인'}
              </div>
              {selectedDateEntries.length > 0 && (
                <span className="rounded-full bg-emerald-600/10 px-2 py-0.5 text-xs font-bold text-emerald-700 tabular-nums">
                  합계{' '}
                  {formatKrwFull(
                    selectedDateEntries.reduce((sum, e) => sum + e.effectiveAmount, 0),
                  )}
                </span>
              )}
            </div>

            {selectedDateEntries.length === 0 ? (
              <p className="rounded-lg border border-dashed bg-background px-3 py-4 text-center text-xs text-muted-foreground">
                선택한 날짜에 등록된 정산 일정이 없습니다.
              </p>
            ) : (
              <div className="space-y-2.5">
                {selectedDateEntries.map((entry) => {
                  const isConfirmed = entry.depositStatus === 'confirmed'
                  const isInvoiceDone =
                    entry.invoiceStatus === 'issued' || entry.invoiceStatus === 'auto'
                  const isAppDone =
                    !entry.requiresApplication || entry.applicationStatus === 'applied'

                  return (
                    <div
                      key={`mobile-${entry.id}`}
                      className="rounded-xl border bg-background p-3 shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setSelectedEntryId(entry.id)}
                              className="text-left text-sm font-semibold text-foreground hover:underline"
                            >
                              {entry.platformName}
                            </button>
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                entry.recordType === 'actual'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-indigo-100 text-indigo-800'
                              }`}
                            >
                              {entry.recordType === 'actual' ? '실정산' : '예상'}
                            </span>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {entry.invoiceMethod}
                            </span>
                          </div>
                          {entry.memo && (
                            <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                              {entry.memo}
                            </p>
                          )}
                        </div>
                        <div className="shrink-0 text-right text-sm font-bold tabular-nums">
                          {formatKrwFull(entry.effectiveAmount)}
                        </div>
                      </div>

                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {entry.requiresApplication && (
                          <Button
                            type="button"
                            variant={isAppDone ? 'secondary' : 'outline'}
                            className="min-h-[44px] flex-1 text-xs"
                            disabled={!canEdit || saving}
                            onClick={() =>
                              handleQuickToggle(
                                entry,
                                { applicationStatus: isAppDone ? 'pending' : 'applied' },
                                isAppDone
                                  ? '정산신청 대기로 변경했습니다.'
                                  : '정산신청 완료로 체크했습니다.',
                              )
                            }
                          >
                            {isAppDone ? '신청완료' : '정산신청 체크'}
                          </Button>
                        )}

                        {entry.requiresManualInvoice && (
                          <Button
                            type="button"
                            variant={isInvoiceDone ? 'secondary' : 'outline'}
                            className="min-h-[44px] flex-1 text-xs"
                            disabled={!canEdit || saving}
                            onClick={() =>
                              handleQuickToggle(
                                entry,
                                { invoiceStatus: isInvoiceDone ? 'pending' : 'issued' },
                                isInvoiceDone
                                  ? '계산서 미발행으로 변경했습니다.'
                                  : '계산서 발행완료로 체크했습니다.',
                              )
                            }
                          >
                            {isInvoiceDone
                              ? `발행완료 (${entry.invoiceMethod})`
                              : `계산서 체크 (${entry.invoiceMethod})`}
                          </Button>
                        )}

                        <Button
                          type="button"
                          variant={isConfirmed ? 'default' : 'outline'}
                          className={`min-h-[44px] flex-1 text-xs ${
                            isConfirmed
                              ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                              : 'border-emerald-300 text-emerald-700'
                          }`}
                          disabled={!canEdit || saving}
                          onClick={() =>
                            handleQuickToggle(
                              entry,
                              {
                                depositStatus: isConfirmed ? 'pending' : 'confirmed',
                                actualAmount: isConfirmed
                                  ? entry.actualAmount
                                  : entry.actualAmount ?? entry.expectedAmount,
                              },
                              isConfirmed
                                ? '입금 미확인으로 변경했습니다.'
                                : '입금확인 완료 처리했습니다.',
                            )
                          }
                        >
                          <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                          {isConfirmed ? '입금완료' : '입금확인 체크'}
                        </Button>

                        {entry.adminUrl && (
                          <a
                            href={entry.adminUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-md border bg-background px-3 text-xs font-medium text-primary"
                          >
                            파트너센터
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* VIEW 2: Tabular List View */}
      {viewMode === 'list' && (
        <section
          aria-label="정산 일정 리스트"
          className="overflow-hidden rounded-xl border bg-card shadow-xs"
        >
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b bg-muted/40 text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium">입금예정일</th>
                  <th className="px-3 py-2.5 font-medium">플랫폼</th>
                  <th className="px-3 py-2.5 font-medium">구분</th>
                  <th className="px-3 py-2.5 font-medium text-center">정산신청</th>
                  <th className="px-3 py-2.5 font-medium">계산서 발행처</th>
                  <th className="px-3 py-2.5 font-medium text-center">발행상태</th>
                  <th className="px-3 py-2.5 font-medium text-right">입금예정금액</th>
                  <th className="px-3 py-2.5 font-medium text-center">입금확인</th>
                  <th className="px-3 py-2.5 font-medium text-center">파트너센터</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filteredEntries.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-sm text-muted-foreground">
                      선택한 조건에 해당하는 정산 일정이 없습니다.
                    </td>
                  </tr>
                ) : (
                  filteredEntries.map((entry) => {
                    const isConfirmed = entry.depositStatus === 'confirmed'
                    const isInvoiceDone =
                      entry.invoiceStatus === 'issued' || entry.invoiceStatus === 'auto'
                    return (
                      <tr
                        key={entry.id}
                        className="transition-colors hover:bg-muted/30"
                      >
                        <td className="whitespace-nowrap px-3 py-2.5 font-medium tabular-nums">
                          {entry.payoutDate}
                        </td>
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => setSelectedEntryId(entry.id)}
                            className="text-left font-semibold text-foreground hover:text-primary hover:underline"
                          >
                            {entry.platformName}
                          </button>
                          {entry.memo && (
                            <div className="max-w-[260px] truncate text-[11px] text-muted-foreground">
                              {entry.memo}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              entry.recordType === 'actual'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                : entry.recordType === 'projected'
                                  ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {entry.recordType === 'actual'
                              ? '실정산'
                              : entry.recordType === 'projected'
                                ? '예상'
                                : '수동'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-center">
                          {entry.requiresApplication ? (
                            <button
                              type="button"
                              disabled={!canEdit || saving}
                              onClick={() =>
                                handleQuickToggle(
                                  entry,
                                  {
                                    applicationStatus:
                                      entry.applicationStatus === 'applied' ? 'pending' : 'applied',
                                  },
                                  entry.applicationStatus === 'applied'
                                    ? '정산신청 대기로 변경했습니다.'
                                    : '정산신청 완료로 체크했습니다.',
                                )
                              }
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                entry.applicationStatus === 'applied'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                              }`}
                            >
                              {entry.applicationStatus === 'applied' ? '신청완료' : '신청필수'}
                            </button>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              entry.requiresManualInvoice
                                ? 'bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                                : 'bg-muted text-muted-foreground'
                            }`}
                          >
                            {entry.invoiceMethod}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-center">
                          <button
                            type="button"
                            disabled={!canEdit || saving}
                            onClick={() =>
                              handleQuickToggle(
                                entry,
                                { invoiceStatus: isInvoiceDone ? 'pending' : 'issued' },
                                isInvoiceDone
                                  ? '계산서 미발행으로 변경했습니다.'
                                  : '계산서 발행완료로 체크했습니다.',
                              )
                            }
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              entry.invoiceStatus === 'auto'
                                ? 'bg-slate-100 text-slate-600'
                                : entry.invoiceStatus === 'issued'
                                  ? 'bg-blue-100 text-blue-800 hover:bg-blue-200'
                                  : 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                            }`}
                          >
                            {entry.invoiceStatus === 'auto'
                              ? '자동발행'
                              : entry.invoiceStatus === 'issued'
                                ? '발행완료'
                                : '미발행'}
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">
                          {formatKrwFull(entry.effectiveAmount)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-center">
                          <button
                            type="button"
                            disabled={!canEdit || saving}
                            aria-label={`${entry.platformName} 입금확인 토글`}
                            onClick={() =>
                              handleQuickToggle(
                                entry,
                                {
                                  depositStatus: isConfirmed ? 'pending' : 'confirmed',
                                  actualAmount: isConfirmed
                                    ? entry.actualAmount
                                    : entry.actualAmount ?? entry.expectedAmount,
                                },
                                isConfirmed
                                  ? '입금 미확인으로 변경했습니다.'
                                  : '입금확인 완료 처리했습니다.',
                              )
                            }
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                              isConfirmed
                                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                : 'border border-slate-300 bg-background text-slate-700 hover:border-emerald-400 hover:text-emerald-700'
                            }`}
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            {isConfirmed ? '입금완료' : '확인대기'}
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-center">
                          {entry.adminUrl ? (
                            <a
                              href={entry.adminUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              열기
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
              {filteredEntries.length > 0 && (
                <tfoot>
                  <tr className="border-t bg-muted/30 font-semibold">
                    <td colSpan={6} className="px-3 py-2.5 text-right">
                      필터 합계 ({filteredEntries.length}건)
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {formatKrwFull(
                        filteredEntries.reduce((sum, e) => sum + e.effectiveAmount, 0),
                      )}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </section>
      )}

      {/* VIEW 3: Platform Settlement Rules Guide (23+ Platforms) */}
      {viewMode === 'rules' && (
        <section
          aria-label="플랫폼별 정산규칙 가이드"
          className="overflow-hidden rounded-xl border bg-card shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="relative w-full sm:w-60">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                  placeholder="플랫폼명, 입금기준, 발행처 검색..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-0.5 text-xs">
                {(
                  [
                    ['all', `전체 (${rules.length})`],
                    ['requires_app', '정산신청 필요(O)'],
                    ['manual_invoice', '직접발행'],
                    ['auto_invoice', '자동발행'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRuleFilter(key)}
                    className={`rounded px-2 py-1 font-medium ${
                      ruleFilter === key
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {canEdit && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => setEditingRule(null)}
              >
                <Plus className="mr-1 h-3.5 w-3.5" />
                플랫폼 규칙 추가
              </Button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b bg-muted/40 text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium">플랫폼</th>
                  <th className="px-3 py-2.5 font-medium">입금기준</th>
                  <th className="px-3 py-2.5 font-medium text-center">정산신청 필요</th>
                  <th className="px-3 py-2.5 font-medium">세금계산서 발행 방식</th>
                  <th className="px-3 py-2.5 font-medium">사업자등록번호</th>
                  <th className="px-3 py-2.5 font-medium text-center">관리자페이지</th>
                  {canEdit && <th className="px-3 py-2.5 font-medium text-center">편집</th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {filteredRules.map((rule) => (
                  <tr key={rule.id} className="transition-colors hover:bg-muted/30">
                    <td className="whitespace-nowrap px-3 py-2.5 font-semibold">
                      {rule.platformName}
                      {rule.channelGroup && (
                        <span className="ml-1.5 rounded bg-muted px-1 py-0.5 text-[10px] font-normal text-muted-foreground">
                          {rule.channelGroup}
                        </span>
                      )}
                    </td>
                    <td className="max-w-[340px] px-3 py-2.5 text-muted-foreground">
                      {rule.payoutBasis || '-'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-center">
                      {rule.requiresApplication ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                          O (필요)
                        </span>
                      ) : (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                          X
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          rule.requiresManualInvoice
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                        }`}
                      >
                        {rule.invoiceMethod}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {rule.businessRegNo || '-'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-center">
                      {rule.adminUrl ? (
                        <a
                          href={rule.adminUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                        >
                          관리자페이지 바로가기
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </td>
                    {canEdit && (
                      <td className="whitespace-nowrap px-3 py-2.5 text-center">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={`${rule.platformName} 규칙 편집`}
                          onClick={() => setEditingRule(rule)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Detail Modal */}
      {selectedEntry && (
        <EntryDetailModal
          entry={selectedEntry}
          canEdit={canEdit}
          saving={saving}
          onClose={() => setSelectedEntryId(null)}
          onQuickToggle={handleQuickToggle}
          onSaveEdit={handleSaveEdit}
          onDelete={handleDeleteEntry}
        />
      )}

      {/* Create Entry Modal */}
      {showCreateModal && (
        <CreateEntryModal
          defaultMonth={month}
          rules={rules}
          saving={saving}
          onClose={() => setShowCreateModal(false)}
          onCreate={handleCreateEntry}
        />
      )}

      {/* Edit/Create Rule Modal */}
      {editingRule !== undefined && (
        <RuleEditorModal
          rule={editingRule}
          saving={saving}
          onClose={() => setEditingRule(undefined)}
          onSave={handleSaveRule}
        />
      )}
    </div>
  )
}
