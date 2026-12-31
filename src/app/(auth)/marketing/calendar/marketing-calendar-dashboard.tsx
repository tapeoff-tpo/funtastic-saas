'use client'

import { useMemo, useState, type FormEvent } from 'react'
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  List,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Pencil,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  buildMonthCalendarWeeks,
  CHANNEL_OPTIONS,
  countEventDurationDays,
  EVENT_TYPE_PRESETS,
  formatShortDateRange,
  formatYearMonthKo,
  getChannelStyle,
  getMonthDateBounds,
  getStatusStyle,
  hasMarginGuardrail35,
  inferChannelCode,
  isFreeSupportEvent,
  overlapsDateRange,
  shiftYearMonth,
  STATUS_OPTIONS,
  summarizeMarketingCalendarEvents,
  type MarketingCalendarEventDto,
} from '@/lib/marketing/calendar-types'

interface MarketingCalendarDashboardProps {
  initialEvents: MarketingCalendarEventDto[]
  canEdit: boolean
  todayYmd: string
}

interface EventFormState {
  id: string | null
  externalKey: string
  title: string
  channel: string
  channelCode: string
  eventType: string
  startDate: string
  endDate: string
  status: string
  sellerBurdenText: string
  marginGuardrailText: string
  participatingSkuCount: string
  participatingSkusSummary: string
  externalEventId: string
  description: string
}

const WEEKDAY_HEADERS = ['일', '월', '화', '수', '목', '금', '토'] as const

function createBlankForm(defaultDate: string): EventFormState {
  return {
    id: null,
    externalKey: '',
    title: '',
    channel: '',
    channelCode: 'naver',
    eventType: '무료지원 기획전',
    startDate: defaultDate,
    endDate: defaultDate,
    status: 'applied',
    sellerBurdenText: '',
    marginGuardrailText: '순마진 35%+',
    participatingSkuCount: '',
    participatingSkusSummary: '',
    externalEventId: '',
    description: '',
  }
}

function eventToFormState(event: MarketingCalendarEventDto): EventFormState {
  return {
    id: event.id,
    externalKey: event.externalKey ?? '',
    title: event.title,
    channel: event.channel,
    channelCode: event.channelCode || inferChannelCode(event.channel),
    eventType: event.eventType,
    startDate: event.startDate,
    endDate: event.endDate,
    status: event.status,
    sellerBurdenText: event.sellerBurdenText ?? '',
    marginGuardrailText: event.marginGuardrailText ?? '',
    participatingSkuCount:
      event.participatingSkuCount !== null && event.participatingSkuCount !== undefined
        ? String(event.participatingSkuCount)
        : '',
    participatingSkusSummary: event.participatingSkusSummary ?? '',
    externalEventId: event.externalEventId ?? '',
    description: event.description ?? '',
  }
}

export function MarketingCalendarDashboard({
  initialEvents,
  canEdit,
  todayYmd,
}: MarketingCalendarDashboardProps) {
  const todayMonth = todayYmd.slice(0, 7)
  const quickMonths = useMemo(
    () => [todayMonth, shiftYearMonth(todayMonth, 1), shiftYearMonth(todayMonth, 2)],
    [todayMonth],
  )
  const highlightMonth = quickMonths[1] // e.g., 2027-01 when today is 2026-12-31

  const [events, setEvents] = useState<MarketingCalendarEventDto[]>(initialEvents)
  const [viewMode, setViewMode] = useState<'calendar' | 'list'>('calendar')
  const [activeMonth, setActiveMonth] = useState<string>(todayMonth)
  const [channelFilter, setChannelFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [selectedMobileDayYmd, setSelectedMobileDayYmd] = useState<string>(todayYmd)
  const [formModalOpen, setFormModalOpen] = useState<boolean>(false)
  const [formState, setFormState] = useState<EventFormState>(() => createBlankForm(todayYmd))
  const [submitting, setSubmitting] = useState<boolean>(false)
  const [refreshing, setRefreshing] = useState<boolean>(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const summary = useMemo(
    () => summarizeMarketingCalendarEvents(events, highlightMonth),
    [events, highlightMonth],
  )

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return events.filter((ev) => {
      if (channelFilter !== 'all' && ev.channelCode !== channelFilter) return false
      if (statusFilter !== 'all' && ev.status !== statusFilter) return false
      if (q) {
        const haystack = [
          ev.title,
          ev.channel,
          ev.eventType,
          ev.statusLabel,
          ev.sellerBurdenText ?? '',
          ev.marginGuardrailText ?? '',
          ev.participatingSkusSummary ?? '',
          ev.externalEventId ?? '',
          ev.description ?? '',
        ]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [events, channelFilter, statusFilter, searchQuery])

  const calendarWeeks = useMemo(
    () => buildMonthCalendarWeeks(activeMonth, filteredEvents),
    [activeMonth, filteredEvents],
  )

  const activeMonthBounds = useMemo(() => getMonthDateBounds(activeMonth), [activeMonth])
  const activeMonthEventsCount = useMemo(
    () =>
      filteredEvents.filter((ev) =>
        overlapsDateRange(ev.startDate, ev.endDate, activeMonthBounds.start, activeMonthBounds.end),
      ).length,
    [filteredEvents, activeMonthBounds],
  )

  const selectedMobileDayEvents = useMemo(
    () =>
      filteredEvents.filter((ev) =>
        overlapsDateRange(ev.startDate, ev.endDate, selectedMobileDayYmd, selectedMobileDayYmd),
      ),
    [filteredEvents, selectedMobileDayYmd],
  )

  const selectedEvent = useMemo(
    () => (selectedEventId ? events.find((ev) => ev.id === selectedEventId) ?? null : null),
    [events, selectedEventId],
  )

  async function handleRefresh() {
    setRefreshing(true)
    try {
      const res = await fetch('/api/marketing/calendar', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || '마케팅 캘린더를 새로고침하지 못했습니다.')
      }
      if (Array.isArray(data.events)) {
        setEvents(data.events)
      }
      toast.success('마케팅 캘린더를 새로고침했습니다.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '새로고침 중 오류가 발생했습니다.')
    } finally {
      setRefreshing(false)
    }
  }

  function openCreateModal(presetDate?: string) {
    setFormState(createBlankForm(presetDate ?? todayYmd))
    setFormModalOpen(true)
  }

  function openEditModal(event: MarketingCalendarEventDto) {
    setSelectedEventId(null)
    setFormState(eventToFormState(event))
    setFormModalOpen(true)
  }

  async function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!formState.title.trim()) {
      toast.error('행사 제목을 입력해주세요.')
      return
    }
    if (!formState.channel.trim()) {
      toast.error('채널명을 입력해주세요.')
      return
    }
    if (formState.endDate < formState.startDate) {
      toast.error('종료일은 시작일보다 빠를 수 없습니다.')
      return
    }

    const skuCountTrimmed = formState.participatingSkuCount.trim()
    const participatingSkuCount =
      skuCountTrimmed === '' ? null : Number.parseInt(skuCountTrimmed, 10)
    if (
      skuCountTrimmed !== ''
      && (Number.isNaN(participatingSkuCount) || (participatingSkuCount ?? -1) < 0)
    ) {
      toast.error('참여 SKU 수는 0 이상의 정수여야 합니다.')
      return
    }

    setSubmitting(true)
    try {
      const isEdit = Boolean(formState.id)
      const payload = {
        ...(isEdit ? { id: formState.id } : {}),
        externalKey: formState.externalKey.trim() || null,
        title: formState.title.trim(),
        channel: formState.channel.trim(),
        channelCode: formState.channelCode || inferChannelCode(formState.channel),
        eventType: formState.eventType.trim() || '기획전',
        startDate: formState.startDate,
        endDate: formState.endDate,
        status: formState.status,
        sellerBurdenText: formState.sellerBurdenText.trim() || null,
        marginGuardrailText: formState.marginGuardrailText.trim() || null,
        participatingSkuCount,
        participatingSkusSummary: formState.participatingSkusSummary.trim() || null,
        externalEventId: formState.externalEventId.trim() || null,
        description: formState.description.trim() || null,
      }

      const res = await fetch('/api/marketing/calendar', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || '일정을 저장하지 못했습니다.')
      }

      const savedEvent: MarketingCalendarEventDto | undefined = isEdit
        ? data.event
        : Array.isArray(data.events)
          ? data.events[0]
          : undefined

      if (savedEvent) {
        setEvents((prev) => {
          const exists = prev.some((item) => item.id === savedEvent.id)
          const next = exists
            ? prev.map((item) => (item.id === savedEvent.id ? savedEvent : item))
            : [...prev, savedEvent]
          return next.sort((a, b) => a.startDate.localeCompare(b.startDate))
        })
        setActiveMonth(savedEvent.startDate.slice(0, 7))
      }

      setFormModalOpen(false)
      toast.success(isEdit ? '마케팅 일정을 수정했습니다.' : '새 마케팅 일정을 등록했습니다.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '저장 중 오류가 발생했습니다.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDelete(event: MarketingCalendarEventDto) {
    if (!canEdit) return
    if (typeof window !== 'undefined') {
      const confirmed = window.confirm(`"${event.title}" 일정을 삭제하시겠습니까?`)
      if (!confirmed) return
    }

    setDeletingId(event.id)
    try {
      const res = await fetch(`/api/marketing/calendar?id=${encodeURIComponent(event.id)}`, {
        method: 'DELETE',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || '일정을 삭제하지 못했습니다.')
      }
      setEvents((prev) => prev.filter((item) => item.id !== event.id))
      if (selectedEventId === event.id) setSelectedEventId(null)
      toast.success('마케팅 일정을 삭제했습니다.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '삭제 중 오류가 발생했습니다.')
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
            <CalendarDays className="h-6 w-6 text-indigo-600" />
            마케팅 캘린더
          </h1>
          <p className="text-xs text-muted-foreground">
            전 채널 기획전·프로모션·마일리지·노출최적화 일정 및 순마진 35%+ 가드레일 통합 관제
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            새로고침
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={() => openCreateModal(todayYmd)}
              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
            >
              <Plus className="h-3.5 w-3.5" />
              일정 등록
            </button>
          )}
        </div>
      </div>

      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-3.5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>진행중 · 신청완료 행사</span>
            <CalendarDays className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">
              {summary.activeOrAppliedCount}건
            </span>
            <span className="text-xs text-slate-500">전체 {summary.totalCount}건</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-600">
            신청완료 {summary.appliedCount} · 승인대기 {summary.appliedPendingCount} · 반영완료{' '}
            {summary.completedCount}
          </p>
        </div>

        <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3.5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-emerald-800">
            <span>무료지원 (셀러분담 0%) 기획전</span>
            <Sparkles className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-emerald-950">
              {summary.freeSupportCount}건
            </span>
            <span className="text-xs text-emerald-700">플랫폼 쿠폰·무료 지원</span>
          </div>
          <p className="mt-1 text-[11px] text-emerald-800/80">
            셀러 추가분담 0% · 쿠폰 100% 플랫폼 부담 중심
          </p>
        </div>

        <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3.5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-blue-800">
            <span>{formatYearMonthKo(highlightMonth)} 주요 프로모션</span>
            <Tag className="h-4 w-4 text-blue-600" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-blue-950">
              {summary.januaryPromoCount}건
            </span>
            <span className="text-xs text-blue-700">설빅세일 · 주말특가 · 팀기획전</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveMonth(highlightMonth)
              setViewMode('calendar')
            }}
            className="mt-1 text-[11px] font-semibold text-blue-700 underline-offset-2 hover:underline"
          >
            {formatYearMonthKo(highlightMonth)} 캘린더 바로 보기 →
          </button>
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-amber-900">
            <span>순마진 가드레일 (35%+) 준수</span>
            <ShieldCheck className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-amber-950">
              {summary.marginGuardrail35Count}건
            </span>
            <span className="text-xs text-amber-800">
              참여 SKU 합계 {summary.totalParticipatingSkuCount}종
            </span>
          </div>
          <p className="mt-1 text-[11px] text-amber-900/80">
            저마진 예외차단 및 TACoS 목표 관리 적용
          </p>
        </div>
      </div>

      {/* Cross-Month Upcoming & Active All-Events Timeline Highlight Band */}
      <section
        aria-label="진행·예정 전체 타임라인 요약"
        className="rounded-lg border border-slate-200 bg-white p-3.5 shadow-xs"
      >
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              진행·예정 전체 타임라인 요약 ({filteredEvents.length}건)
            </h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              연말·연초 전체 흐름 한눈에 보기
            </span>
          </div>
          <span className="text-[11px] text-slate-500">
            항목 클릭 시 상세 가드레일·참여 SKU 확인
          </span>
        </div>

        {filteredEvents.length === 0 ? (
          <p className="rounded-md bg-slate-50 px-3 py-4 text-center text-xs text-slate-500">
            조건에 해당하는 마케팅 일정이 없습니다.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
            {filteredEvents.map((ev) => {
              const ch = getChannelStyle(ev.channelCode, ev.channel)
              const st = getStatusStyle(ev.status)
              const days = countEventDurationDays(ev.startDate, ev.endDate)
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => setSelectedEventId(ev.id)}
                  className={`flex flex-col justify-between rounded-md border border-slate-200 border-l-4 ${ch.borderClass} bg-white p-2.5 text-left transition hover:border-slate-300 hover:bg-slate-50/70`}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${ch.badgeClass}`}
                        >
                          {ch.shortLabel}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                          {ev.eventType}
                        </span>
                      </div>
                      <span
                        className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${st.badgeClass}`}
                      >
                        <span>{st.symbol}</span>
                        <span>{st.label}</span>
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs font-semibold text-slate-900">
                      {ev.title}
                    </p>
                  </div>

                  <div className="mt-2 space-y-1 border-t border-slate-100 pt-1.5 text-[11px]">
                    <div className="flex items-center justify-between text-slate-600">
                      <span className="font-medium text-slate-800">
                        {formatShortDateRange(ev.startDate, ev.endDate)} ({days}일)
                      </span>
                      {ev.participatingSkuCount !== null && (
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                          참여 {ev.participatingSkuCount}종
                        </span>
                      )}
                    </div>
                    {ev.sellerBurdenText && (
                      <p className="truncate text-[11px] text-emerald-700">
                        분담: {ev.sellerBurdenText}
                      </p>
                    )}
                    {ev.marginGuardrailText && (
                      <p className="truncate text-[11px] text-amber-800">
                        가드레일: {ev.marginGuardrailText}
                      </p>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* Controls & View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-xs">
        {/* Month quick-jump buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-label="이전 달"
            onClick={() => setActiveMonth((m) => shiftYearMonth(m, -1))}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          {quickMonths.map((ym) => {
            const isCurrent = activeMonth === ym
            return (
              <button
                key={ym}
                type="button"
                onClick={() => {
                  setActiveMonth(ym)
                  setViewMode('calendar')
                }}
                className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                  isCurrent
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {formatYearMonthKo(ym)}
              </button>
            )
          })}

          {!quickMonths.includes(activeMonth) && (
            <span className="rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white">
              {formatYearMonthKo(activeMonth)}
            </span>
          )}

          <button
            type="button"
            aria-label="다음 달"
            onClick={() => setActiveMonth((m) => shiftYearMonth(m, 1))}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        {/* Filters + View Mode Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="행사명·채널·가드레일 검색"
              aria-label="일정 검색"
              className="h-8 w-48 rounded-md border border-slate-200 bg-white pr-2.5 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <select
            aria-label="채널 필터"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">전체 채널</option>
            {CHANNEL_OPTIONS.map((ch) => (
              <option key={ch.code} value={ch.code}>
                {ch.label}
              </option>
            ))}
          </select>

          <select
            aria-label="상태 필터"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">전체 상태</option>
            {STATUS_OPTIONS.map((st) => (
              <option key={st.code} value={st.code}>
                {st.label}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === 'calendar'}
              onClick={() => setViewMode('calendar')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold transition ${
                viewMode === 'calendar'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" />
              월간 캘린더
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold transition ${
                viewMode === 'list'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              전체 일정 리스트
            </button>
          </div>
        </div>
      </div>

      {/* Main Content: Monthly Calendar Grid OR List View */}
      {viewMode === 'calendar' ? (
        <section
          aria-label={`${formatYearMonthKo(activeMonth)} 월간 캘린더`}
          className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">
                {formatYearMonthKo(activeMonth)}
              </h2>
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                이 달 일정 {activeMonthEventsCount}건
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
              {(['naver', 'zigzag', 'ssg', 'esm', 'multi'] as const).map((code) => {
                const st = getChannelStyle(code)
                return (
                  <span key={code} className="inline-flex items-center gap-1">
                    <span className={`h-2.5 w-2.5 rounded-full ${st.dotClass}`} />
                    {st.shortLabel}
                  </span>
                )
              })}
            </div>
          </div>

          {/* Weekday Headers */}
          <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50/70 text-center text-xs font-semibold">
            {WEEKDAY_HEADERS.map((label, idx) => (
              <div
                key={label}
                className={`py-2 ${
                  idx === 0 ? 'text-rose-600' : idx === 6 ? 'text-blue-600' : 'text-slate-600'
                }`}
              >
                {label}
              </div>
            ))}
          </div>

          {/* Weeks with multi-day continuous bars */}
          <div className="divide-y divide-slate-200">
            {calendarWeeks.map((week) => (
              <div key={week.weekIndex} className="relative min-h-[112px]">
                {/* Day background cells */}
                <div className="grid grid-cols-7 divide-x divide-slate-100">
                  {week.days.map((day) => {
                    const isToday = day.ymd === todayYmd
                    const isMobileSelected = day.ymd === selectedMobileDayYmd
                    return (
                      <div
                        key={day.ymd}
                        onClick={() => setSelectedMobileDayYmd(day.ymd)}
                        className={`min-h-[84px] cursor-pointer p-1 sm:min-h-[112px] sm:p-1.5 ${
                          day.inCurrentMonth ? 'bg-white' : 'bg-slate-50/70'
                        } ${
                          isToday
                            ? 'bg-indigo-50/30 ring-1 ring-inset ring-indigo-400'
                            : isMobileSelected
                              ? 'bg-sky-50/50 ring-1 ring-inset ring-sky-400 lg:bg-white lg:ring-0'
                              : ''
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-semibold ${
                              isToday
                                ? 'bg-indigo-600 text-white'
                                : !day.inCurrentMonth
                                  ? 'text-slate-400'
                                  : day.dayOfWeek === 0
                                    ? 'text-rose-600'
                                    : day.dayOfWeek === 6
                                      ? 'text-blue-600'
                                      : 'text-slate-800'
                            }`}
                          >
                            {day.dayOfMonth}
                          </span>
                          <div className="flex items-center gap-1">
                            {isToday && (
                              <span className="rounded bg-indigo-100 px-1 py-0.5 text-[9px] font-bold text-indigo-700">
                                오늘
                              </span>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                aria-label={`${day.ymd} 일정 추가`}
                                onClick={() => openCreateModal(day.ymd)}
                                className="flex h-5 w-5 items-center justify-center rounded text-slate-400 opacity-0 transition hover:bg-slate-100 hover:text-indigo-600 focus:opacity-100 group-hover:opacity-100"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Stacked continuous event bars overlay */}
                {week.bars.length > 0 && (
                  <div
                    className="pointer-events-none absolute inset-x-0 top-8 z-10 grid grid-cols-7 gap-y-1 px-1 pb-1"
                    style={{
                      gridTemplateRows: `repeat(${Math.max(1, week.laneCount)}, minmax(22px, auto))`,
                    }}
                  >
                    {week.bars.map((bar) => {
                      const ch = getChannelStyle(bar.event.channelCode, bar.event.channel)
                      const st = getStatusStyle(bar.event.status)
                      return (
                        <button
                          key={`${week.weekIndex}-${bar.event.id}`}
                          type="button"
                          onClick={() => setSelectedEventId(bar.event.id)}
                          title={`${bar.event.title} (${bar.event.startDate} ~ ${bar.event.endDate})`}
                          style={{
                            gridColumn: `${bar.startCol + 1} / span ${bar.spanCols}`,
                            gridRow: bar.lane + 1,
                          }}
                          className={`pointer-events-auto mx-0.5 flex items-center gap-1 truncate px-2 py-0.5 text-left text-[11px] font-medium shadow-xs transition ${ch.barClass} ${
                            bar.continuesBefore ? 'rounded-l-none' : 'rounded-l'
                          } ${bar.continuesAfter ? 'rounded-r-none' : 'rounded-r'}`}
                        >
                          <span className="shrink-0 text-[10px]" aria-hidden="true">
                            {st.symbol}
                          </span>
                          <span className="truncate">{bar.event.title}</span>
                          {bar.event.participatingSkuCount !== null && bar.spanCols >= 2 && (
                            <span className="ml-auto shrink-0 rounded bg-black/15 px-1 text-[10px]">
                              {bar.event.participatingSkuCount}종
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Mobile Selected-Day Agenda Card List (< lg) */}
          <div
            data-testid="mobile-calendar-day-agenda"
            className="border-t border-slate-200 bg-slate-50/70 p-3 lg:hidden"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-800">
                {selectedMobileDayYmd} 일정 ({selectedMobileDayEvents.length}건)
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => openCreateModal(selectedMobileDayYmd)}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-indigo-200 bg-white px-2.5 text-xs font-semibold text-indigo-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  일정 추가
                </button>
              )}
            </div>
            {selectedMobileDayEvents.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-4 text-center text-xs text-slate-500">
                선택한 날짜에 등록된 마케팅 일정이 없습니다.
              </p>
            ) : (
              <div className="space-y-2">
                {selectedMobileDayEvents.map((ev) => {
                  const ch = getChannelStyle(ev.channelCode, ev.channel)
                  const st = getStatusStyle(ev.status)
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => setSelectedEventId(ev.id)}
                      className="flex w-full items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3 text-left shadow-2xs active:bg-slate-50"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-bold ${ch.badgeClass}`}>
                            {ev.channel}
                          </span>
                          <span className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${st.badgeClass}`}>
                            {st.symbol} {st.label}
                          </span>
                        </div>
                        <div className="truncate text-xs font-bold text-slate-900">{ev.title}</div>
                        <div className="text-[11px] text-slate-500">
                          {ev.startDate} ~ {ev.endDate}
                        </div>
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-indigo-600">상세 ›</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </section>
      ) : (
        /* List View */
        <section
          aria-label="전체 마케팅 일정 리스트"
          className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs"
        >
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 whitespace-nowrap">기간</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">채널</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">유형</th>
                  <th className="px-3 py-2.5">행사명 / 외부 ID</th>
                  <th className="px-3 py-2.5">셀러 분담률</th>
                  <th className="px-3 py-2.5">순마진 가드레일</th>
                  <th className="px-3 py-2.5 whitespace-nowrap text-right">참여 SKU</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">상태</th>
                  <th className="px-3 py-2.5 whitespace-nowrap text-right">관리</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredEvents.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                      조건에 맞는 마케팅 일정이 없습니다.
                    </td>
                  </tr>
                ) : (
                  filteredEvents.map((ev) => {
                    const ch = getChannelStyle(ev.channelCode, ev.channel)
                    const st = getStatusStyle(ev.status)
                    const days = countEventDurationDays(ev.startDate, ev.endDate)
                    return (
                      <tr
                        key={ev.id}
                        className="transition hover:bg-slate-50/80"
                      >
                        <td className="px-3 py-2.5 whitespace-nowrap font-medium text-slate-900">
                          <div>{ev.startDate}</div>
                          <div className="text-[11px] text-slate-500">
                            {ev.endDate !== ev.startDate ? `~ ${ev.endDate} (${days}일)` : '당일 (1일)'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold ${ch.badgeClass}`}
                          >
                            {ev.channel}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-slate-700">
                          {ev.eventType}
                        </td>
                        <td className="max-w-xs px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => setSelectedEventId(ev.id)}
                            className="text-left font-semibold text-slate-900 hover:text-indigo-700 hover:underline"
                          >
                            {ev.title}
                          </button>
                          {ev.externalEventId && (
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              ID: {ev.externalEventId}
                            </div>
                          )}
                        </td>
                        <td className="max-w-[200px] px-3 py-2.5 text-slate-700">
                          <span className={isFreeSupportEvent(ev) ? 'font-medium text-emerald-700' : ''}>
                            {ev.sellerBurdenText || '-'}
                          </span>
                        </td>
                        <td className="max-w-[220px] px-3 py-2.5 text-slate-700">
                          <span className={hasMarginGuardrail35(ev) ? 'font-medium text-amber-800' : ''}>
                            {ev.marginGuardrailText || '-'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right font-semibold text-slate-800">
                          {ev.participatingSkuCount !== null ? `${ev.participatingSkuCount}종` : '-'}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${st.badgeClass}`}
                          >
                            <span>{st.symbol}</span>
                            <span>{st.label}</span>
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedEventId(ev.id)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                            >
                              상세
                            </button>
                            {canEdit && (
                              <>
                                <button
                                  type="button"
                                  aria-label={`${ev.title} 수정`}
                                  onClick={() => openEditModal(ev)}
                                  className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 hover:text-indigo-700"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`${ev.title} 삭제`}
                                  disabled={deletingId === ev.id}
                                  onClick={() => handleDelete(ev)}
                                  className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Event Detail Modal */}
      {selectedEvent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="마케팅 일정 상세"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${
                      getChannelStyle(selectedEvent.channelCode, selectedEvent.channel).badgeClass
                    }`}
                  >
                    {selectedEvent.channel}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {selectedEvent.eventType}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-semibold ${
                      getStatusStyle(selectedEvent.status).badgeClass
                    }`}
                  >
                    <span>{getStatusStyle(selectedEvent.status).symbol}</span>
                    <span>{getStatusStyle(selectedEvent.status).label}</span>
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">{selectedEvent.title}</h3>
              </div>
              <button
                type="button"
                aria-label="상세 닫기"
                onClick={() => setSelectedEventId(null)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 px-5 py-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-md bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">진행 기간</div>
                  <div className="mt-0.5 font-semibold text-slate-900">
                    {selectedEvent.startDate} ~ {selectedEvent.endDate} (
                    {countEventDurationDays(selectedEvent.startDate, selectedEvent.endDate)}일)
                  </div>
                </div>
                <div className="rounded-md bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">플랫폼 기획전/신청 ID</div>
                  <div className="mt-0.5 font-semibold text-slate-900">
                    {selectedEvent.externalEventId || '-'}
                  </div>
                </div>
              </div>

              <div className="rounded-md border border-emerald-200 bg-emerald-50/50 p-3">
                <div className="text-[11px] font-semibold text-emerald-800">셀러 분담률 · 비용 조건</div>
                <div className="mt-0.5 text-sm font-semibold text-emerald-950">
                  {selectedEvent.sellerBurdenText || '미기재'}
                </div>
              </div>

              <div className="rounded-md border border-amber-200 bg-amber-50/50 p-3">
                <div className="text-[11px] font-semibold text-amber-900">순마진 · 광고효율 가드레일</div>
                <div className="mt-0.5 text-sm font-semibold text-amber-950">
                  {selectedEvent.marginGuardrailText || '미기재'}
                </div>
              </div>

              <div className="rounded-md border border-slate-200 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-600">참여 상품 · SKU</span>
                  {selectedEvent.participatingSkuCount !== null && (
                    <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                      총 {selectedEvent.participatingSkuCount}종
                    </span>
                  )}
                </div>
                <p className="mt-1 whitespace-pre-wrap text-slate-800">
                  {selectedEvent.participatingSkusSummary || '-'}
                </p>
              </div>

              {selectedEvent.description && (
                <div className="rounded-md border border-slate-200 p-3">
                  <div className="text-[11px] font-semibold text-slate-600">상세 내용 및 메모</div>
                  <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">
                    {selectedEvent.description}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                <span>동기화 키: {selectedEvent.externalKey || '수동 등록'}</span>
                <span>등록/수정: {selectedEvent.createdBy || '관리자'}</span>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={() => {
                  setActiveMonth(selectedEvent.startDate.slice(0, 7))
                  setViewMode('calendar')
                  setSelectedEventId(null)
                }}
                className="text-xs font-medium text-indigo-700 hover:underline"
              >
                {formatYearMonthKo(selectedEvent.startDate.slice(0, 7))} 캘린더로 이동
              </button>
              <div className="flex items-center gap-2">
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditModal(selectedEvent)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      수정
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === selectedEvent.id}
                      onClick={() => handleDelete(selectedEvent)}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      삭제
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedEventId(null)}
                  className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  닫기
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Event Modal */}
      {formModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={formState.id ? '마케팅 일정 수정' : '마케팅 일정 등록'}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-base font-bold text-slate-900">
                {formState.id ? '마케팅 일정 수정' : '마케팅 일정 등록'}
              </h3>
              <button
                type="button"
                aria-label="모달 닫기"
                onClick={() => setFormModalOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleFormSubmit} className="space-y-3.5 px-5 py-4 text-xs">
              <div>
                <label htmlFor="mc-title" className="mb-1 block font-semibold text-slate-700">
                  행사/일정 제목 *
                </label>
                <input
                  id="mc-title"
                  type="text"
                  required
                  value={formState.title}
                  onChange={(e) => setFormState((s) => ({ ...s, title: e.target.value }))}
                  placeholder="예: [지그재그] 라이프 주말특가 (쿠폰 100% 플랫폼 지원)"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="mc-channel" className="mb-1 block font-semibold text-slate-700">
                    채널명 *
                  </label>
                  <input
                    id="mc-channel"
                    type="text"
                    required
                    value={formState.channel}
                    onChange={(e) => {
                      const val = e.target.value
                      setFormState((s) => ({
                        ...s,
                        channel: val,
                        channelCode: inferChannelCode(val),
                      }))
                    }}
                    placeholder="예: 네이버 스마트스토어(살림딜)"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mc-channel-code" className="mb-1 block font-semibold text-slate-700">
                    채널 컬러 코드
                  </label>
                  <select
                    id="mc-channel-code"
                    value={formState.channelCode}
                    onChange={(e) => setFormState((s) => ({ ...s, channelCode: e.target.value }))}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  >
                    {CHANNEL_OPTIONS.map((ch) => (
                      <option key={ch.code} value={ch.code}>
                        {ch.label} ({ch.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div>
                  <label htmlFor="mc-start-date" className="mb-1 block font-semibold text-slate-700">
                    시작일 *
                  </label>
                  <input
                    id="mc-start-date"
                    type="date"
                    required
                    value={formState.startDate}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        startDate: e.target.value,
                        endDate: s.endDate < e.target.value ? e.target.value : s.endDate,
                      }))
                    }
                    className="w-full rounded-md border border-slate-300 px-2.5 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mc-end-date" className="mb-1 block font-semibold text-slate-700">
                    종료일 *
                  </label>
                  <input
                    id="mc-end-date"
                    type="date"
                    required
                    value={formState.endDate}
                    onChange={(e) => setFormState((s) => ({ ...s, endDate: e.target.value }))}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mc-event-type" className="mb-1 block font-semibold text-slate-700">
                    유형 *
                  </label>
                  <input
                    id="mc-event-type"
                    list="mc-event-type-presets"
                    type="text"
                    required
                    value={formState.eventType}
                    onChange={(e) => setFormState((s) => ({ ...s, eventType: e.target.value }))}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                  <datalist id="mc-event-type-presets">
                    {EVENT_TYPE_PRESETS.map((preset) => (
                      <option key={preset} value={preset} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label htmlFor="mc-status" className="mb-1 block font-semibold text-slate-700">
                    상태 *
                  </label>
                  <select
                    id="mc-status"
                    value={formState.status}
                    onChange={(e) => setFormState((s) => ({ ...s, status: e.target.value }))}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st.code} value={st.code}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="mc-burden" className="mb-1 block font-semibold text-slate-700">
                    셀러 분담률 · 비용 조건
                  </label>
                  <input
                    id="mc-burden"
                    type="text"
                    value={formState.sellerBurdenText}
                    onChange={(e) => setFormState((s) => ({ ...s, sellerBurdenText: e.target.value }))}
                    placeholder="예: 셀러 분담 0% (쿠폰 100% 플랫폼 부담)"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mc-margin" className="mb-1 block font-semibold text-slate-700">
                    순마진 · 광고효율 가드레일
                  </label>
                  <input
                    id="mc-margin"
                    type="text"
                    value={formState.marginGuardrailText}
                    onChange={(e) => setFormState((s) => ({ ...s, marginGuardrailText: e.target.value }))}
                    placeholder="예: 순마진 35%+ · 목표 TACoS ≤ 15%"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="mc-sku-count" className="mb-1 block font-semibold text-slate-700">
                    참여 SKU 수
                  </label>
                  <input
                    id="mc-sku-count"
                    type="number"
                    min={0}
                    step={1}
                    value={formState.participatingSkuCount}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, participatingSkuCount: e.target.value }))
                    }
                    placeholder="예: 10"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mc-ext-event-id" className="mb-1 block font-semibold text-slate-700">
                    플랫폼 기획전/신청 ID
                  </label>
                  <input
                    id="mc-ext-event-id"
                    type="text"
                    value={formState.externalEventId}
                    onChange={(e) => setFormState((s) => ({ ...s, externalEventId: e.target.value }))}
                    placeholder="예: eventId 365"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="mc-ext-key" className="mb-1 block font-semibold text-slate-700">
                    외부 동기화 키 (선택)
                  </label>
                  <input
                    id="mc-ext-key"
                    type="text"
                    disabled={Boolean(formState.id)}
                    value={formState.externalKey}
                    onChange={(e) => setFormState((s) => ({ ...s, externalKey: e.target.value }))}
                    placeholder="봇 업서트용 고유키"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs disabled:bg-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mc-sku-summary" className="mb-1 block font-semibold text-slate-700">
                  참여 상품 요약
                </label>
                <input
                  id="mc-sku-summary"
                  type="text"
                  value={formState.participatingSkusSummary}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, participatingSkusSummary: e.target.value }))
                  }
                  placeholder="예: 낫카페 2종 + 일오삼공 4종 총 6종"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="mc-description" className="mb-1 block font-semibold text-slate-700">
                  상세 내용 및 가드레일 메모
                </label>
                <textarea
                  id="mc-description"
                  rows={3}
                  value={formState.description}
                  onChange={(e) => setFormState((s) => ({ ...s, description: e.target.value }))}
                  placeholder="기획전 조건, 예외차단 상품, 지급 예정일, MD 담당자 메모 등을 기록하세요."
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setFormModalOpen(false)}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submitting ? '저장 중...' : formState.id ? '수정 저장' : '일정 등록'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
