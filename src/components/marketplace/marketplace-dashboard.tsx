'use client'

import { useState, useRef, useTransition, useMemo, useCallback, useEffect } from 'react'
import Link from 'next/link'
import { useCollectPoll, type JobLogResult } from '@/lib/hooks/use-collect-poll'
import { StatusBadge } from './status-badge'
import { SyncedScrollContainer } from '@/components/ui/synced-scroll'
import { useColumnSizing } from '@/lib/hooks/use-column-sizing'
import { getIntegrationInfo, type IntegrationMethod } from '@/lib/marketplace/integration-methods'
import { getMarketplacePortalLink } from '@/lib/marketplace/portal-links'
import type { ConnectionStatus } from '@/lib/marketplace/types'
import {
  createExcelImportTemplate,
  deleteExcelImportTemplate,
  updateExcelImportTemplate,
  type ExcelImportTemplateView,
} from '@/app/(auth)/orders/collect/actions'
import {
  ORDER_IMPORT_FIELDS,
  type OrderImportField,
  type OrderImportMapping,
} from '@/lib/orders/excel-import-fields'
import type {
  ManualMappingRematchSummary,
  UnmappedOrderListResult,
} from '@/lib/orders/manual-mapping'
import { OrderManualMappingPanel } from './order-manual-mapping-panel'

interface Connection {
  id: string
  marketplaceId: string
  displayName: string
  status: string
  lastCheckedAt: Date | null
  lastErrorMessage: string | null
  expiresAt: Date | null
  isManual: boolean
  integrationMethod: IntegrationMethod
  linkedMarketplaces?: string[]
  latestJobLog?: {
    status: string
    ordersCollected: number | null
    claimsCollected: number | null
    errorMessage: string | null
    progressMessage: string | null
    completedAt: Date | null
    createdAt: Date
  } | null
}

interface MarketplaceDashboardProps {
  connections: Connection[]
  importTemplates: ExcelImportTemplateView[]
}

function formatRelativeTime(date: Date): string {
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMinutes = Math.floor(diffMs / 60000)
  if (diffMinutes < 1) return '방금 전'
  if (diffMinutes < 60) return `${diffMinutes}분 전`
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours}시간 전`
  const diffDays = Math.floor(diffHours / 24)
  return `${diffDays}일 전`
}

function formatDateTime(date: Date): string {
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}분 ${String(seconds).padStart(2, '0')}초`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return `${hours}시간 ${restMinutes}분`
}

function isExpiringSoon(expiresAt: Date): boolean {
  const now = new Date()
  const sevenDays = 7 * 24 * 60 * 60 * 1000
  return expiresAt.getTime() - now.getTime() < sevenDays
}

function formatLatestJobLog(log: NonNullable<Connection['latestJobLog']>): string {
  if (log.status === 'failed') {
    return log.errorMessage ?? log.progressMessage ?? '수집 실패'
  }

  if (log.status === 'cancelled') return '수집 취소됨'

  if (log.status === 'completed') {
    return `주문 ${formatOrderCollectResult(log)}`
  }

  return log.progressMessage ?? '수집 진행 중'
}

function formatCollectionSummary(log: Pick<NonNullable<Connection['latestJobLog']>, 'ordersCollected' | 'claimsCollected'>): string {
  const orders = log.ordersCollected ?? 0
  const claims = log.claimsCollected ?? 0
  return claims > 0
    ? `주문 ${orders}건 · 클레임 ${claims}건 수집/갱신`
    : `주문 ${orders}건 수집/갱신`
}

function formatOrderCollectResult(log: Pick<JobLogResult, 'ordersCollected' | 'claimsCollected' | 'progressMessage'>): string {
  const splitSummary = log.progressMessage?.match(/^\d+건 신규수집 \/ \d+건 갱신$/)
  const claims = log.claimsCollected ?? 0
  if (splitSummary) {
    return claims > 0 ? `${splitSummary[0]} · 클레임 ${claims}건` : splitSummary[0]
  }
  const orders = log.ordersCollected ?? 0
  return claims > 0
    ? `${orders}건 수집/갱신 · 클레임 ${claims}건`
    : `${orders}건 수집/갱신`
}

function parseSplitOrderCollectSummary(log: Pick<JobLogResult, 'progressMessage'>): { fresh: number; updated: number } | null {
  const match = log.progressMessage?.match(/^(\d+)건 신규수집 \/ (\d+)건 갱신$/)
  if (!match) return null
  return { fresh: Number(match[1]), updated: Number(match[2]) }
}

function formatCollectionCount(log: Pick<NonNullable<Connection['latestJobLog']>, 'ordersCollected' | 'claimsCollected'>): string {
  const parts = [`주문 ${log.ordersCollected ?? 0}건`]
  if ((log.claimsCollected ?? 0) > 0) {
    parts.push(`클레임 ${log.claimsCollected}건`)
  }
  return parts.join(' · ')
}

/**
 * 위험순 점수 — 작을수록 화면 상단으로.
 * 0 오류 → 1 만료임박 → 2 미수집(lastCheckedAt 없음) → 3 연결됨(오래된순) → 4 엑셀(수동)
 */
function riskScore(c: Connection): number {
  if (c.isManual) return 4
  if (c.status === 'error') return 0
  if (c.expiresAt && isExpiringSoon(c.expiresAt)) return 1
  if (c.lastCheckedAt == null) return 2
  return 3
}

type FilterKey = 'all' | 'api' | 'hub' | 'rpa' | 'excel' | 'connected' | 'error' | 'expiring'
type CollectionRangeMode = 'preset' | 'custom'

function toDateInputValue(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function daysAgoInputValue(daysAgo: number): string {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  return toDateInputValue(date)
}

const DEFAULT_IMPORT_MAPPINGS: OrderImportMapping[] = ORDER_IMPORT_FIELDS.map((field) => ({
  field: field.field,
  excelColumn: field.label,
}))

const JOIN_SEPARATORS: { value: string; label: string }[] = [
  { value: ' ', label: '공백' },
  { value: '[,]', label: '[,]' },
  { value: '(,)', label: '(,)' },
  { value: ' / ', label: ' / ' },
  { value: '#', label: '#' },
  { value: '<,>', label: '<,>' },
]

const IMPORT_TEMPLATE_KEY = 'orders.collect.selectedImportTemplateId'

function normalizeTemplateName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, '')
}

function findTemplateForConnection(
  connection: Connection,
  templates: ExcelImportTemplateView[],
): ExcelImportTemplateView | null {
  const displayName = normalizeTemplateName(connection.displayName)
  const marketplaceId = normalizeTemplateName(connection.marketplaceId)

  return templates.find((template) => {
    const templateName = normalizeTemplateName(template.name)
    const aliases = template.aliases?.map(normalizeTemplateName) ?? []
    return (
      templateName.includes(displayName) ||
      displayName.includes(templateName.replace('주문수집', '')) ||
      templateName.includes(marketplaceId) ||
      aliases.some((alias) =>
        alias.includes(displayName) ||
        displayName.includes(alias) ||
        alias.includes(marketplaceId) ||
        marketplaceId.includes(alias),
      )
    )
  }) ?? null
}

export function MarketplaceDashboard({ connections, importTemplates: initialImportTemplates }: MarketplaceDashboardProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [importTemplateModal, setImportTemplateModal] = useState<{
    templateId?: string
    draftName?: string
  } | null>(null)
  const [importTemplates, setImportTemplates] = useState(initialImportTemplates)
  const [selectedImportTemplateId, setSelectedImportTemplateId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    return window.localStorage.getItem(IMPORT_TEMPLATE_KEY)
  })
  const [collectionRangeMode, setCollectionRangeMode] = useState<CollectionRangeMode>('preset')
  const [manualLookbackDays, setManualLookbackDays] = useState(3)
  const [manualDateFrom, setManualDateFrom] = useState(() => daysAgoInputValue(2))
  const [manualDateTo, setManualDateTo] = useState(() => toDateInputValue(new Date()))
  const [filter, setFilter] = useState<FilterKey>('all')
  const [search, setSearch] = useState('')
  const { collecting, logs, startCollect, cancelCollect, clearResults } = useCollectPoll()
  const [now, setNow] = useState(() => Date.now())
  const [manualMappingOpen, setManualMappingOpen] = useState(false)
  const [manualMappingBatchOrderIds, setManualMappingBatchOrderIds] = useState<string[]>([])
  const [manualMappingBatchLabel, setManualMappingBatchLabel] = useState<string | null>(null)
  const [manualMappingRefreshTrigger, setManualMappingRefreshTrigger] = useState(0)

  const openManualMappingForBatch = useCallback((orderIds: string[], label: string | null) => {
    setManualMappingBatchOrderIds(orderIds)
    setManualMappingBatchLabel(label)
    setManualMappingRefreshTrigger((prev) => prev + 1)
    setManualMappingOpen(true)
  }, [])

  useEffect(() => {
    if (!logs?.some((log) => log.status === 'queued' || log.status === 'running')) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [logs])

  const connectedMarkets = useMemo(
    () => connections.filter((c) => c.status !== 'disconnected' && !c.isManual),
    [connections]
  )

  // 필터 카운트 — 칩에 표시
  const counts = useMemo(() => {
    const c = { all: connections.length, api: 0, hub: 0, rpa: 0, excel: 0, connected: 0, error: 0, expiring: 0 }
    for (const conn of connections) {
      c[conn.integrationMethod]++
      if (conn.status === 'error') c.error++
      else {
        c.connected++
        if (conn.expiresAt && isExpiringSoon(conn.expiresAt)) c.expiring++
      }
    }
    return c
  }, [connections])

  // 필터 + 검색 + 위험순 정렬
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return connections
      .filter((c) => {
        if (filter === 'api') return c.integrationMethod === 'api'
        if (filter === 'hub') return c.integrationMethod === 'hub'
        if (filter === 'rpa') return c.integrationMethod === 'rpa'
        if (filter === 'excel') return c.integrationMethod === 'excel'
        if (filter === 'connected') return !c.isManual && c.status !== 'disconnected' && c.status !== 'error'
        if (filter === 'error') return c.status === 'error'
        if (filter === 'expiring') return !c.isManual && !!c.expiresAt && isExpiringSoon(c.expiresAt)
        return true
      })
      .filter((c) => (q ? c.displayName.toLowerCase().includes(q) : true))
      .sort((a, b) => {
        const ra = riskScore(a)
        const rb = riskScore(b)
        if (ra !== rb) return ra - rb
        // 같은 점수면 lastCheckedAt 오래된 순 (null 먼저)
        const ta = a.lastCheckedAt?.getTime() ?? 0
        const tb = b.lastCheckedAt?.getTime() ?? 0
        if (ta !== tb) return ta - tb
        return a.displayName.localeCompare(b.displayName, 'ko-KR')
      })
  }, [connections, filter, search])

  const eligibleSelectable = useMemo(
    () => visible.filter((c) => !c.isManual && c.status !== 'disconnected'),
    [visible]
  )
  const visibleSections = useMemo(() => {
    const api = visible.filter((c) => c.integrationMethod === 'api')
    const hub = visible.filter((c) => c.integrationMethod === 'hub')
    const rpa = visible.filter((c) => c.integrationMethod === 'rpa')
    const excel = visible.filter((c) => c.integrationMethod === 'excel')
    return [
      { key: 'hub', label: '연동몰', description: '여러 쇼핑몰을 모아주는 중계 API로 주문을 수집합니다.', rows: hub },
      { key: 'api', label: 'API 연동', description: '공식/제휴 API로 주문을 수집합니다', rows: api },
      { key: 'rpa', label: 'RPA 자동화', description: '판매자센터 화면에서 엑셀 다운로드를 자동화합니다', rows: rpa },
      { key: 'excel', label: '엑셀 수동', description: '주문 엑셀 업로드로 수집합니다', rows: excel },
    ].filter((section) => section.rows.length > 0)
  }, [visible])
  const activeImportTemplate = useMemo(() => {
    if (importTemplates.length === 0) return null
    return importTemplates.find((t) => t.id === selectedImportTemplateId) ?? importTemplates[0]
  }, [importTemplates, selectedImportTemplateId])
  const allEligibleSelected =
    eligibleSelectable.length > 0 && eligibleSelectable.every((c) => selected.has(c.id))
  const someEligibleSelected =
    eligibleSelectable.some((c) => selected.has(c.id)) && !allEligibleSelected

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allEligibleSelected) {
        for (const c of eligibleSelectable) next.delete(c.id)
      } else {
        for (const c of eligibleSelectable) next.add(c.id)
      }
      return next
    })
  }, [allEligibleSelected, eligibleSelectable])

  const handleCollectSelected = () => {
    const ids = [...selected].filter((id) =>
      connectedMarkets.some((c) => c.id === id)
    )
    if (ids.length === 0) return
    startCollect(ids, getCollectionOptions())
  }

  const handleCollectAll = () => {
    if (connectedMarkets.length === 0) return
    startCollect(connectedMarkets.map((c) => c.id), getCollectionOptions())
  }

  const handleCollectOne = (connectionId: string) => {
    startCollect([connectionId], getCollectionOptions())
  }

  const getCollectionOptions = () => collectionRangeMode === 'custom'
    ? { manualDateFrom, manualDateTo }
    : { manualLookbackDays }

  const nameMap = Object.fromEntries(
    connections.map((c) => [c.id, c.displayName])
  )

  const enrichedLogs = logs?.map((l) => ({
    ...l,
    displayName: l.connectionId
      ? (nameMap[l.connectionId] ?? l.marketplaceId ?? '오류')
      : (l.marketplaceId ?? '오류'),
  }))

  const allDone = enrichedLogs && enrichedLogs.every(
    (l) => l.status === 'completed' || l.status === 'failed' || l.status === 'cancelled'
  )
  const showModal = enrichedLogs && enrichedLogs.length > 0

  const totalOrders = enrichedLogs?.reduce((sum, r) => sum + (r.ordersCollected ?? 0), 0) ?? 0
  const totalSplitSummary = enrichedLogs?.reduce(
    (sum, r) => {
      const parsed = parseSplitOrderCollectSummary(r)
      if (!parsed) return sum
      return {
        fresh: sum.fresh + parsed.fresh,
        updated: sum.updated + parsed.updated,
        count: sum.count + 1,
      }
    },
    { fresh: 0, updated: 0, count: 0 },
  ) ?? { fresh: 0, updated: 0, count: 0 }
  const totalClaims = enrichedLogs?.reduce((sum, r) => sum + (r.claimsCollected ?? 0), 0) ?? 0
  const successCount = enrichedLogs?.filter((r) => r.status === 'completed').length ?? 0
  const failCount = enrichedLogs?.filter((r) => r.status === 'failed').length ?? 0
  const cancelledCount = enrichedLogs?.filter((r) => r.status === 'cancelled').length ?? 0
  const activeLog = enrichedLogs?.find((r) => r.status === 'running')
    ?? enrichedLogs?.find((r) => r.status === 'queued')
  const activeStartedAt = activeLog?.startedAt || activeLog?.createdAt
    ? new Date(activeLog.startedAt ?? activeLog.createdAt!)
    : null
  const activeElapsed = activeStartedAt ? formatElapsed(now - activeStartedAt.getTime()) : null

  // 컬럼 너비 — localStorage 에 저장
  const [columnSizing, setColumnSizing] = useColumnSizing('marketplace-dashboard')

  // 테이블 헤더 정의
  const cols = [
    { id: 'select', label: '', size: 36 },
    { id: 'type', label: '타입', size: 50 },
    { id: 'name', label: '마켓명', size: 200 },
    { id: 'status', label: '상태', size: 90 },
    { id: 'lastCheck', label: '마지막수집', size: 110 },
    { id: 'expires', label: '만료', size: 90 },
    { id: 'note', label: '알림', size: 260 },
    { id: 'actions', label: '액션', size: 260 },
  ]
  const flexibleColumnId = 'note'
  const minTableWidth = cols.reduce((s, c) => s + (columnSizing[c.id] ?? c.size), 0)
  const sizeOf = (id: string) => columnSizing[id] ?? cols.find((c) => c.id === id)!.size
  const columnWidthStyle = (id: string) =>
    id === flexibleColumnId
      ? { minWidth: sizeOf(id) }
      : { width: sizeOf(id) }

  const onResize = (id: string) => (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault()
    const startX = 'touches' in e ? e.touches[0].clientX : e.clientX
    const startSize = sizeOf(id)
    const move = (ev: MouseEvent | TouchEvent) => {
      const x = 'touches' in ev ? ev.touches[0].clientX : ev.clientX
      const delta = x - startX
      const next = Math.max(40, startSize + delta)
      setColumnSizing((prev) => ({ ...prev, [id]: next }))
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('touchmove', move)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('touchend', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('touchmove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('touchend', up)
  }

  const filterChips: { key: FilterKey; label: string; count: number; dot?: string }[] = [
    { key: 'all', label: '전체', count: counts.all },
    { key: 'api', label: 'API', count: counts.api, dot: 'bg-emerald-500' },
    { key: 'hub', label: '연동몰', count: counts.hub, dot: 'bg-cyan-500' },
    { key: 'rpa', label: 'RPA', count: counts.rpa, dot: 'bg-violet-500' },
    { key: 'excel', label: '엑셀', count: counts.excel, dot: 'bg-blue-500' },
    { key: 'connected', label: '연결됨', count: counts.connected, dot: 'bg-green-500' },
    { key: 'error', label: '오류', count: counts.error, dot: 'bg-red-500' },
    { key: 'expiring', label: '만료임박', count: counts.expiring, dot: 'bg-amber-500' },
  ]

  const pickImportTemplate = (templateId: string) => {
    setSelectedImportTemplateId(templateId)
    window.localStorage.setItem(IMPORT_TEMPLATE_KEY, templateId)
  }

  const openImportTemplateModal = (draftName?: string, templateId?: string) => {
    setImportTemplateModal({
      templateId: templateId ?? activeImportTemplate?.id,
      draftName,
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <h1 className="text-2xl font-bold">주문 수집</h1>
        <div className="flex flex-wrap items-center gap-1 lg:justify-end">
          <label className="flex items-center gap-1 rounded-md border bg-white px-2 py-1 text-xs">
            <span className="whitespace-nowrap">수집기간</span>
            <select
              value={collectionRangeMode === 'custom' ? 'custom' : manualLookbackDays}
              onChange={(e) => {
                if (e.target.value === 'custom') {
                  setCollectionRangeMode('custom')
                } else {
                  setCollectionRangeMode('preset')
                  setManualLookbackDays(Number(e.target.value))
                }
              }}
              className="bg-transparent text-xs outline-none"
              title="주문수집 기간"
            >
              <option value={1}>1일</option>
              <option value={3}>3일</option>
              <option value={6}>6일</option>
              <option value={9}>9일</option>
              <option value={14}>14일</option>
              <option value="custom">직접</option>
            </select>
          </label>
          {collectionRangeMode === 'custom' && (
            <div className="flex items-center gap-1 rounded-md border bg-white px-2 py-1 text-xs">
              <input
                type="date"
                value={manualDateFrom}
                max={manualDateTo}
                onChange={(e) => setManualDateFrom(e.target.value)}
                className="w-[116px] bg-transparent text-xs outline-none"
                title="수집 시작일"
              />
              <span className="text-muted-foreground">~</span>
              <input
                type="date"
                value={manualDateTo}
                min={manualDateFrom}
                max={toDateInputValue(new Date())}
                onChange={(e) => setManualDateTo(e.target.value)}
                className="w-[116px] bg-transparent text-xs outline-none"
                title="수집 종료일"
              />
            </div>
          )}
          {selected.size > 0 && (
            <>
              <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                {selected.size}개 선택
              </span>
              <button
                type="button"
                onClick={handleCollectSelected}
                disabled={collecting}
                className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/80 disabled:opacity-50"
              >
                {collecting ? '수집 중...' : '선택 수집'}
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="rounded-md border bg-white px-2 py-1 text-xs hover:bg-muted"
              >
                선택 해제
              </button>
            </>
          )}
          {selected.size === 0 && connectedMarkets.length > 0 && (
            <button
              type="button"
              onClick={handleCollectAll}
              disabled={collecting}
              className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/80 disabled:opacity-50"
            >
              {collecting ? '수집 중...' : `전체 수집 (${connectedMarkets.length})`}
            </button>
          )}
          <Link
            href="/settings/marketplaces"
            className="rounded-md border bg-white px-3 py-1 text-xs font-medium hover:bg-muted"
          >
            연동 관리
          </Link>
          {importTemplates.length > 0 && (
            <select
              value={activeImportTemplate?.id ?? ''}
              onChange={(e) => pickImportTemplate(e.target.value)}
              className="rounded-md border bg-white px-2 py-1 text-xs"
              title="엑셀 업로드에 사용할 주문수집 양식"
            >
              {importTemplates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => openImportTemplateModal()}
            className="rounded-md border bg-white px-3 py-1 text-xs font-medium hover:bg-muted"
            title="주문수집 엑셀 양식 만들기 또는 수정"
          >
            엑셀양식관리
          </button>
          <OrderConfirmationExcelUpload onOpenManualMapping={openManualMappingForBatch} />
          <button
            type="button"
            onClick={() => setManualMappingOpen((prev) => !prev)}
            className={`rounded-md border px-3 py-1 text-xs font-medium ${
              manualMappingOpen
                ? 'border-amber-400 bg-amber-100 text-amber-900'
                : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
            }`}
            title="매핑 전 세트 분리·미확정 세트 보류·수동 SKU 매핑 및 재매칭"
          >
            세트 분리 · 수동 매핑
          </button>
        </div>
      </div>

      <OrderManualMappingPanel
        open={manualMappingOpen}
        onOpenChange={setManualMappingOpen}
        batchOrderIds={manualMappingBatchOrderIds}
        batchLabel={manualMappingBatchLabel}
        refreshTrigger={manualMappingRefreshTrigger}
      />

      {/* 상단 툴바: 필터칩 + 검색 */}
      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
        {filterChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            onClick={() => setFilter(chip.key)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              filter === chip.key
                ? 'border-primary bg-primary text-primary-foreground'
                : 'bg-white hover:bg-muted'
            }`}
          >
            {chip.dot && <span className={`h-2 w-2 rounded-full ${chip.dot}`} />}
            {chip.label}
            <span
              className={`rounded-full px-1.5 text-[10px] ${
                filter === chip.key ? 'bg-primary-foreground/20' : 'bg-muted-foreground/10'
              }`}
            >
              {chip.count}
            </span>
          </button>
        ))}
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="마켓명 검색"
          className="ml-2 w-[180px] rounded-md border bg-white px-2 py-1 text-xs placeholder:text-muted-foreground"
        />
      </div>

      {/* 테이블 */}
      {visible.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-muted/30 px-4 py-12 text-center text-sm text-muted-foreground">
          {connections.length === 0 ? (
            <div className="space-y-3">
              <p>주문수집에 사용할 연동이 없습니다.</p>
              <Link
                href="/settings/marketplaces"
                className="inline-flex rounded-md border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
              >
                마켓연동 등록으로 이동
              </Link>
            </div>
          ) : (
            '조건에 맞는 마켓이 없습니다.'
          )}
        </div>
      ) : (
        <SyncedScrollContainer>
          <table className="w-full table-fixed text-xs" style={{ minWidth: minTableWidth }}>
            <colgroup>
              {cols.map((c) => (
                <col key={c.id} style={c.id === flexibleColumnId ? undefined : { width: sizeOf(c.id) }} />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-[1] bg-muted/50">
              <tr className="border-b">
                {cols.map((c) => (
                  <th
                    key={c.id}
                    style={columnWidthStyle(c.id)}
                    className="relative whitespace-nowrap px-2 py-1.5 text-left font-medium text-muted-foreground"
                  >
                    {c.id === 'select' ? (
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5"
                        checked={allEligibleSelected}
                        ref={(el) => { if (el) el.indeterminate = someEligibleSelected }}
                        onChange={toggleSelectAll}
                        aria-label="모두 선택"
                      />
                    ) : (
                      c.label
                    )}
                    <div
                      onMouseDown={onResize(c.id)}
                      onTouchStart={onResize(c.id)}
                      className="absolute right-0 top-0 h-full w-1 cursor-col-resize select-none touch-none bg-transparent hover:bg-blue-400"
                      aria-label="컬럼 너비 조절"
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleSections.map((section) => (
                <SectionRows
                  key={section.key}
                  section={section}
                  selected={selected}
                  onToggle={toggleSelect}
                  onCollectOne={handleCollectOne}
                  collecting={collecting}
                  importTemplates={importTemplates}
                  fallbackImportTemplate={null}
                  onEditImportTemplate={openImportTemplateModal}
                  onExcelUploaded={openManualMappingForBatch}
                  sizeOf={sizeOf}
                />
              ))}
            </tbody>
          </table>
        </SyncedScrollContainer>
      )}

      {importTemplateModal && (
        <ExcelImportTemplateModal
          templates={importTemplates}
          onTemplatesChange={setImportTemplates}
          onTemplateSaved={pickImportTemplate}
          initialTemplateId={importTemplateModal.templateId}
          initialName={importTemplateModal.draftName}
          onClose={() => setImportTemplateModal(null)}
        />
      )}

      {/* Results modal */}
      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={allDone ? clearResults : undefined}
        >
          <div
            className="flex max-h-[calc(100vh-2rem)] w-full max-w-md flex-col overflow-hidden rounded-xl border bg-background shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b px-5 py-4">
              <h2 className="text-base font-semibold">
                {allDone ? '수집 결과' : '수집 진행 중...'}
              </h2>
              <div className="flex items-center gap-2">
                {!allDone && (
                  <button
                    onClick={cancelCollect}
                    className="rounded-md border border-red-300 px-3 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                  >
                    강제 종료
                  </button>
                )}
                <button
                  onClick={clearResults}
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="닫기"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {!allDone && activeLog && (
              <div className="shrink-0 border-b bg-blue-50 px-5 py-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium text-blue-900">{activeLog.displayName}</span>
                  {activeElapsed && (
                    <span className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-blue-700">
                      경과 {activeElapsed}
                    </span>
                  )}
                </div>
                <p className="mt-1 break-words text-xs text-blue-800">
                  현재 단계: {activeLog.progressMessage ?? (activeLog.status === 'queued' ? '대기 중...' : '수집 중...')}
                </p>
              </div>
            )}

            <div className="min-h-0 flex-1 divide-y overflow-y-auto px-5">
              {enrichedLogs!.map((r, i) => (
                <ResultRow key={i} log={r} now={now} />
              ))}
            </div>

            {allDone && (
              <div className="shrink-0 border-t bg-muted/30 px-5 py-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    {successCount > 0 && (
                      <span>
                        {totalSplitSummary.count > 0 ? (
                          <>
                            총 <span className="font-semibold text-foreground">{totalSplitSummary.fresh}건</span> 신규수집 /{' '}
                            <span className="font-semibold text-foreground">{totalSplitSummary.updated}건</span> 갱신
                          </>
                        ) : (
                          <>총 <span className="font-semibold text-foreground">{totalOrders}건</span> 수집/갱신</>
                        )}
                        {totalClaims > 0 && (
                          <> (클레임 <span className="font-semibold text-foreground">{totalClaims}건</span>)</>
                        )}
                      </span>
                    )}
                    {failCount > 0 && (
                      <span className={successCount > 0 ? 'ml-2' : ''}>{failCount}개 실패</span>
                    )}
                    {cancelledCount > 0 && (
                      <span className={successCount > 0 || failCount > 0 ? 'ml-2' : ''}>{cancelledCount}개 취소</span>
                    )}
                  </p>
                  <button
                    onClick={clearResults}
                    className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/80"
                  >
                    닫기
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function SectionRows({
  section,
  selected,
  onToggle,
  onCollectOne,
  collecting,
  importTemplates,
  fallbackImportTemplate,
  onEditImportTemplate,
  onExcelUploaded,
  sizeOf,
}: {
  section: {
    key: string
    label: string
    description: string
    rows: Connection[]
  }
  selected: Set<string>
  onToggle: (id: string) => void
  onCollectOne: (id: string) => void
  collecting: boolean
  importTemplates: ExcelImportTemplateView[]
  fallbackImportTemplate: ExcelImportTemplateView | null
  onEditImportTemplate: (draftName?: string, templateId?: string) => void
  onExcelUploaded: (orderIds: string[], label: string | null) => void
  sizeOf: (id: string) => number
}) {
  return (
    <>
      <tr className="border-y bg-muted/40">
        <td colSpan={8} className="px-2 py-1.5">
          <div className="flex items-center gap-2 text-[11px]">
            <span className="font-semibold text-foreground">{section.label}</span>
            <span className="text-muted-foreground">{section.description}</span>
            <span className="ml-auto rounded-full bg-background px-2 py-0.5 font-medium text-muted-foreground">
              {section.rows.length}개
            </span>
          </div>
        </td>
      </tr>
      {section.rows.map((conn, idx) => (
        <ConnRow
          key={conn.id}
          conn={conn}
          isSelected={selected.has(conn.id)}
          onToggle={onToggle}
          onCollectOne={onCollectOne}
          collecting={collecting}
          importTemplate={findTemplateForConnection(conn, importTemplates) ?? fallbackImportTemplate}
          onEditImportTemplate={onEditImportTemplate}
          onExcelUploaded={onExcelUploaded}
          zebra={idx % 2 === 1}
          sizeOf={sizeOf}
        />
      ))}
    </>
  )
}

function ConnRow({
  conn,
  isSelected,
  onToggle,
  onCollectOne,
  collecting,
  importTemplate,
  onEditImportTemplate,
  onExcelUploaded,
  zebra,
  sizeOf,
}: {
  conn: Connection
  isSelected: boolean
  onToggle: (id: string) => void
  onCollectOne: (id: string) => void
  collecting: boolean
  importTemplate: ExcelImportTemplateView | null
  onEditImportTemplate: (draftName?: string, templateId?: string) => void
  onExcelUploaded: (orderIds: string[], label: string | null) => void
  zebra: boolean
  sizeOf: (id: string) => number
}) {
  const isDisconnected = conn.status === 'disconnected'
  const isManual = conn.isManual
  const integrationInfo = getIntegrationInfo(conn.integrationMethod)
  const eligibleForCollect = conn.integrationMethod !== 'excel' && !isDisconnected
  const expiringSoon = !!conn.expiresAt && isExpiringSoon(conn.expiresAt)
  const errorMsg = conn.status === 'error' ? conn.lastErrorMessage : null
  const latestJobMessage = conn.latestJobLog ? formatLatestJobLog(conn.latestJobLog) : null
  const latestJobCount = conn.latestJobLog?.status === 'completed'
    ? formatCollectionCount(conn.latestJobLog)
    : null
  const latestJobAt = conn.latestJobLog
    ? new Date(conn.latestJobLog.completedAt ?? conn.latestJobLog.createdAt)
    : null
  const portalLink = getMarketplacePortalLink(conn.marketplaceId)

  return (
    <tr
      className={`group border-b transition-colors hover:bg-muted/50 ${zebra ? 'bg-gray-50/50' : 'bg-white'}`}
    >
      {/* select */}
      <td style={{ width: sizeOf('select') }} className="px-2 py-1.5 align-middle">
        {eligibleForCollect ? (
          <input
            type="checkbox"
            className="h-3.5 w-3.5"
            checked={isSelected}
            onChange={() => onToggle(conn.id)}
            aria-label={`${conn.displayName} 선택`}
          />
        ) : (
          <span className="inline-block h-3.5 w-3.5" />
        )}
      </td>
      {/* type */}
      <td style={{ width: sizeOf('type') }} className="px-2 py-1.5 align-middle">
        <span
          className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium ${
            conn.integrationMethod === 'excel'
              ? 'bg-blue-100 text-blue-700'
              : conn.integrationMethod === 'hub'
                ? 'bg-cyan-100 text-cyan-700'
              : conn.integrationMethod === 'rpa'
                ? 'bg-violet-100 text-violet-700'
                : 'bg-emerald-100 text-emerald-700'
          }`}
          title={integrationInfo.description}
        >
          {integrationInfo.label}
        </span>
      </td>
      {/* name */}
      <td style={{ width: sizeOf('name') }} className="overflow-hidden whitespace-nowrap px-2 py-1.5 align-middle">
        <span className="truncate font-medium">{conn.displayName}</span>
      </td>
      {/* status */}
      <td style={{ width: sizeOf('status') }} className="px-2 py-1.5 align-middle">
        {isManual ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <StatusBadge status={conn.status as ConnectionStatus} />
        )}
      </td>
      {/* lastCheck */}
      <td style={{ width: sizeOf('lastCheck') }} className="whitespace-nowrap px-2 py-1.5 align-middle text-muted-foreground">
        {isManual ? '—' : conn.lastCheckedAt ? formatRelativeTime(conn.lastCheckedAt) : '확인 안됨'}
      </td>
      {/* expires */}
      <td style={{ width: sizeOf('expires') }} className="whitespace-nowrap px-2 py-1.5 align-middle">
        {isManual || !conn.expiresAt ? (
          <span className="text-muted-foreground">—</span>
        ) : expiringSoon ? (
          <span className="text-amber-600">{conn.expiresAt.toLocaleDateString('ko-KR')}</span>
        ) : (
          <span className="text-muted-foreground">{conn.expiresAt.toLocaleDateString('ko-KR')}</span>
        )}
      </td>
      {/* note */}
      <td style={{ minWidth: sizeOf('note') }} className="overflow-hidden px-2 py-1.5 align-middle">
        {errorMsg ? (
          <span className="line-clamp-2 text-red-600" title={errorMsg}>
            {errorMsg}
          </span>
        ) : latestJobMessage ? (
          <div
            className={
              conn.latestJobLog?.status === 'failed'
                ? 'text-red-600'
                : conn.latestJobLog?.status === 'completed'
                  ? 'text-emerald-700'
                  : 'text-muted-foreground'
            }
            title={`${latestJobMessage}${latestJobAt ? ` · ${formatDateTime(latestJobAt)}` : ''}`}
          >
            <div className="line-clamp-1">{latestJobMessage}</div>
            {latestJobAt && (
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                마지막 수집 이력 {formatDateTime(latestJobAt)}
                {latestJobCount ? ` · ${latestJobCount}` : ''}
              </div>
            )}
          </div>
        ) : expiringSoon ? (
          <span className="text-amber-600">인증 만료 임박</span>
        ) : conn.integrationMethod === 'excel' ? (
          <span className="text-muted-foreground">엑셀 업로드 전용</span>
        ) : conn.integrationMethod === 'hub' ? (
          <span className="line-clamp-2 text-muted-foreground" title={conn.linkedMarketplaces?.join(', ')}>
            {conn.linkedMarketplaces && conn.linkedMarketplaces.length > 0
              ? `연동몰: ${conn.linkedMarketplaces.join(', ')}`
              : '연동몰: EMP 설정 전체'}
          </span>
        ) : conn.integrationMethod === 'rpa' ? (
          <span className="text-muted-foreground">RPA 자동 다운로드 준비</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      {/* actions */}
      <td style={{ width: sizeOf('actions') }} className="px-2 py-1.5 align-middle">
        <div className="flex items-center gap-1">
          {eligibleForCollect && (
            <button
              type="button"
              onClick={() => onCollectOne(conn.id)}
              disabled={collecting}
              className="rounded border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50"
            >
              수집
            </button>
          )}
          <ExcelUploadButton
            marketplaceId={conn.marketplaceId}
            displayName={conn.displayName}
            disabled={false}
            template={importTemplate}
            onUploaded={onExcelUploaded}
          />
          <button
            type="button"
            onClick={() => onEditImportTemplate(`${conn.displayName} 주문수집`, importTemplate?.id)}
            className="rounded border px-2 py-0.5 text-xs hover:bg-muted"
            title={
              importTemplate
                ? `${importTemplate.name} 양식 수정`
                : `${conn.displayName}용 주문수집 양식 만들기`
            }
          >
            양식
          </button>
          {portalLink && (
            <a
              href={portalLink.href}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded border px-2 py-0.5 text-xs hover:bg-muted"
              title={`${conn.displayName} 판매자센터 열기`}
            >
              이동
            </a>
          )}
        </div>
      </td>
    </tr>
  )
}

function ExcelUploadButton({
  marketplaceId,
  displayName,
  disabled,
  template,
  onUploaded,
}: {
  marketplaceId: string
  displayName: string
  disabled: boolean
  template: ExcelImportTemplateView | null
  onUploaded?: (orderIds: string[], label: string | null) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [result, setResult] = useState<{ inserted: number; skipped: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleFile = async (file: File) => {
    setUploading(true)
    setResult(null)
    setError(null)

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('marketplaceId', marketplaceId)
      formData.append('marketplaceName', displayName)
      if (template) formData.append('templateId', template.id)

      const res = await fetch('/api/orders/import', { method: 'POST', body: formData })
      const data = await res.json()

      if (!res.ok) {
        setError(data.error || '업로드 실패')
      } else {
        if (Array.isArray(data.errors) && data.errors.length > 0) {
          const firstError = data.errors[0]
          setError(firstError?.message ?? data.error ?? '업로드 실패')
        }
        setResult({ inserted: data.inserted ?? 0, skipped: data.skipped ?? 0 })
        if ((data.inserted ?? 0) > 0 && onUploaded) {
          const orderIds = Array.isArray(data.insertedOrderIds) ? data.insertedOrderIds as string[] : []
          onUploaded(orderIds, `${displayName} · ${file.name}`)
        }
        setTimeout(() => setResult(null), 5000)
      }
    } catch {
      setError('네트워크 오류')
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) handleFile(f)
        }}
      />
      <button
        type="button"
        onClick={() => !disabled && !uploading && inputRef.current?.click()}
        disabled={disabled || uploading}
        title={
          result
            ? `${result.inserted}건 등록${result.skipped ? ` (${result.skipped} 중복)` : ''}`
            : error ?? `엑셀 업로드${template ? ` (${template.name})` : ' (기본 양식)'}`
        }
        className={`rounded border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50 ${
          error ? 'border-red-300 text-red-600' : result ? 'border-emerald-300 text-emerald-600' : ''
        }`}
      >
        {uploading ? (
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" />
            업로드중
          </span>
        ) : result ? (
          `${result.inserted}건↑`
        ) : error ? (
          '실패'
        ) : (
          '엑셀'
        )}
      </button>
    </>
  )
}

function ExcelImportTemplateModal({
  templates,
  onTemplatesChange,
  onTemplateSaved,
  initialTemplateId,
  initialName,
  onClose,
}: {
  templates: ExcelImportTemplateView[]
  onTemplatesChange: (templates: ExcelImportTemplateView[]) => void
  onTemplateSaved?: (templateId: string) => void
  initialTemplateId?: string
  initialName?: string
  onClose: () => void
}) {
  const initialTemplate = initialTemplateId
    ? templates.find((template) => template.id === initialTemplateId) ?? null
    : null
  const [editing, setEditing] = useState<ExcelImportTemplateView | null>(initialTemplate)
  const [name, setName] = useState(initialTemplate?.name ?? initialName ?? '')
  const [mappings, setMappings] = useState<OrderImportMapping[]>(
    initialTemplate?.mappings.length ? initialTemplate.mappings : DEFAULT_IMPORT_MAPPINGS,
  )
  const [selectedField, setSelectedField] = useState<OrderImportField>(
    ORDER_IMPORT_FIELDS[0]?.field ?? 'orderNumber',
  )
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const startCreate = () => {
    setEditing(null)
    setName(initialName ?? '')
    setMappings(DEFAULT_IMPORT_MAPPINGS)
    setError(null)
  }

  const startEdit = (template: ExcelImportTemplateView) => {
    setEditing(template)
    setName(template.name)
    setMappings(template.mappings.length > 0 ? template.mappings : DEFAULT_IMPORT_MAPPINGS)
    setError(null)
  }

  const addMapping = () => {
    const fieldDef = ORDER_IMPORT_FIELDS.find((field) => field.field === selectedField)
    if (!fieldDef) return
    setMappings((prev) => [
      ...prev,
      { field: fieldDef.field, excelColumn: fieldDef.label, joinSeparator: ' ' },
    ])
  }

  const updateMapping = (index: number, patch: Partial<OrderImportMapping>) => {
    setMappings((prev) => prev.map((mapping, idx) => (idx === index ? { ...mapping, ...patch } : mapping)))
  }

  const removeMapping = (index: number) => {
    setMappings((prev) => prev.filter((_, idx) => idx !== index))
  }

  const moveMapping = (index: number, direction: 'up' | 'down') => {
    setMappings((prev) => {
      const next = [...prev]
      const swapIndex = direction === 'up' ? index - 1 : index + 1
      if (swapIndex < 0 || swapIndex >= next.length) return prev
      ;[next[index], next[swapIndex]] = [next[swapIndex], next[index]]
      return next
    })
  }

  const addExtraColumn = (index: number, columnName: string) => {
    const trimmed = columnName.trim()
    if (!trimmed) return
    setMappings((prev) =>
      prev.map((mapping, idx) => {
        if (idx !== index) return mapping
        const current = mapping.extraColumns ?? []
        if (current.includes(trimmed)) return mapping
        return { ...mapping, extraColumns: [...current, trimmed], joinSeparator: mapping.joinSeparator ?? ' ' }
      }),
    )
  }

  const removeExtraColumn = (index: number, columnName: string) => {
    setMappings((prev) =>
      prev.map((mapping, idx) => {
        if (idx !== index) return mapping
        const next = (mapping.extraColumns ?? []).filter((col) => col !== columnName)
        return { ...mapping, extraColumns: next.length > 0 ? next : undefined }
      }),
    )
  }

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)
    const formData = new FormData()
    formData.set('name', name)
    formData.set('mappings', JSON.stringify(mappings))
    if (editing && !editing.isDefault) formData.set('templateId', editing.id)

    startTransition(async () => {
      const result = editing && !editing.isDefault
        ? await updateExcelImportTemplate(formData)
        : await createExcelImportTemplate(formData)

      if (result.error) {
        setError(result.error)
        return
      }
      if (result.templates) {
        onTemplatesChange(result.templates)
        const savedTemplate = [...result.templates]
          .reverse()
          .find((template) =>
            editing && !editing.isDefault ? template.id === editing.id : template.name === name.trim(),
          )
        if (savedTemplate) onTemplateSaved?.(savedTemplate.id)
      }
      startCreate()
    })
  }

  const handleDelete = (template: ExcelImportTemplateView) => {
    if (!window.confirm(`${template.name} 양식을 삭제할까요?`)) return
    setError(null)

    startTransition(async () => {
      const result = await deleteExcelImportTemplate(template.id)
      if (result.error) {
        setError(result.error)
        return
      }
      if (result.templates) onTemplatesChange(result.templates)
      if (editing?.id === template.id) startCreate()
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[86vh] w-full max-w-4xl flex-col rounded-xl border bg-background shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <div>
            <h2 className="text-base font-semibold">주문수집 엑셀양식관리</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              업로드할 엑셀의 헤더명을 주문 필드에 맞춰 저장합니다.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="닫기"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[240px_1fr] overflow-hidden">
          <aside className="overflow-y-auto border-r bg-muted/20 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold">저장된 양식</h3>
              <button
                type="button"
                onClick={startCreate}
                className="rounded-md border bg-white px-2 py-1 text-xs hover:bg-muted"
              >
                새 양식
              </button>
            </div>
            {templates.length === 0 ? (
              <p className="rounded-md border border-dashed bg-white px-3 py-6 text-center text-xs text-muted-foreground">
                저장된 주문수집 양식이 없습니다.
              </p>
            ) : (
              <div className="space-y-1">
                {templates.map((template) => (
                  <div
                    key={template.id}
                    className={`rounded-md border bg-white p-2 ${
                      editing?.id === template.id ? 'border-primary' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => startEdit(template)}
                      className="block w-full truncate text-left text-sm font-medium hover:underline"
                      title={template.name}
                    >
                      {template.name}
                    </button>
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">{template.mappings.length}개 매핑</span>
                      {template.isDefault ? (
                        <span className="text-muted-foreground">기본</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDelete(template)}
                          disabled={isPending}
                          className="text-red-600 hover:underline disabled:opacity-50"
                        >
                          삭제
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>

          <form onSubmit={handleSubmit} className="min-h-0 overflow-y-auto p-5">
            <div className="mb-4">
              <label htmlFor="import-template-name" className="mb-1 block text-sm font-medium">
                양식 이름
              </label>
              <input
                id="import-template-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="예: 스마트스토어 수동수집, 자사몰 주문서"
                className="w-full rounded-md border px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="mb-2 block text-sm font-medium">
                열 구성 <span className="text-xs text-muted-foreground">(헤더, 출력 항목, 출력내용, 합치기를 자유롭게 수정)</span>
              </label>
              <div className="mb-3 flex items-center gap-2">
                <select
                  value={selectedField}
                  onChange={(e) => setSelectedField(e.target.value as OrderImportField)}
                  className="flex-1 rounded-md border px-3 py-2 text-sm"
                >
                  {ORDER_IMPORT_FIELDS.map((field) => (
                    <option key={field.field} value={field.field}>
                      {field.label} ({field.field})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={addMapping}
                  className="rounded-md border px-3 py-2 text-sm hover:bg-muted"
                >
                  행추가
                </button>
              </div>

              <div className="overflow-hidden rounded-md border">
                <div className="grid grid-cols-[2rem_1fr_16rem_1fr_6rem] items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <span>#</span>
                  <span>헤더 <span className="normal-case text-[10px] text-muted-foreground/80">(Excel 헤더명)</span></span>
                  <span>출력 항목 <span className="normal-case text-[10px] text-muted-foreground/80">(저장될 주문 필드 + 합치기)</span></span>
                  <span>출력내용 <span className="normal-case text-[10px] text-muted-foreground/80">(비우면 Excel 값, 입력 시 고정)</span></span>
                  <span className="text-right">동작</span>
                </div>
                {mappings.map((mapping, idx) => {
                  const fieldDef = ORDER_IMPORT_FIELDS.find((field) => field.field === mapping.field)
                  return (
                    <div
                      key={`${mapping.field}-${idx}`}
                      className="grid grid-cols-[2rem_1fr_16rem_1fr_6rem] items-start gap-2 border-b px-3 py-1.5 last:border-b-0"
                    >
                      <span className="pt-1.5 text-center text-xs text-muted-foreground">{idx + 1}</span>
                      <input
                        type="text"
                        value={mapping.excelColumn}
                        onChange={(e) => updateMapping(idx, { excelColumn: e.target.value })}
                        placeholder={fieldDef?.label ?? 'Excel 헤더명'}
                        className="rounded border px-2 py-1 text-sm"
                      />
                      <div className="flex flex-wrap items-center gap-1">
                        <select
                          value={mapping.field}
                          onChange={(e) => updateMapping(idx, { field: e.target.value })}
                          className="rounded border bg-white px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                          aria-label="출력 항목 선택"
                        >
                          {ORDER_IMPORT_FIELDS.map((field) => (
                            <option key={field.field} value={field.field}>
                              {field.label} ({field.field})
                            </option>
                          ))}
                        </select>
                        {(mapping.extraColumns ?? []).map((extraColumn) => (
                          <span
                            key={extraColumn}
                            className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] text-emerald-700"
                          >
                            + {extraColumn}
                            <button
                              type="button"
                              onClick={() => removeExtraColumn(idx, extraColumn)}
                              className="text-emerald-500 hover:text-emerald-800"
                              aria-label={`${extraColumn} 합치기 해제`}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        <input
                          type="text"
                          placeholder="+ 합칠 헤더"
                          className="w-24 rounded border px-1 py-0.5 text-[11px]"
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter') return
                            e.preventDefault()
                            addExtraColumn(idx, e.currentTarget.value)
                            e.currentTarget.value = ''
                          }}
                          onBlur={(e) => {
                            addExtraColumn(idx, e.currentTarget.value)
                            e.currentTarget.value = ''
                          }}
                        />
                        {(mapping.extraColumns ?? []).length > 0 && (
                          <select
                            value={mapping.joinSeparator ?? ' '}
                            onChange={(e) => updateMapping(idx, { joinSeparator: e.target.value })}
                            className="rounded border bg-white px-1 py-0.5 text-[11px]"
                            aria-label="구분자"
                            title="합쳐진 값 사이에 들어갈 구분자"
                          >
                            {JOIN_SEPARATORS.map((separator) => (
                              <option key={separator.value} value={separator.value}>
                                {separator.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <input
                        type="text"
                        value={mapping.fixedValue ?? ''}
                        onChange={(e) => updateMapping(idx, { fixedValue: e.target.value })}
                        placeholder="자동 (Excel 값 사용)"
                        className="rounded border px-2 py-1 text-sm"
                      />
                      <div className="flex items-center justify-end gap-1 pt-0.5">
                        <button
                          type="button"
                          onClick={() => moveMapping(idx, 'up')}
                          disabled={idx === 0}
                          className="rounded px-1.5 text-xs hover:bg-muted disabled:opacity-30"
                          aria-label="위로"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          onClick={() => moveMapping(idx, 'down')}
                          disabled={idx === mappings.length - 1}
                          className="rounded px-1.5 text-xs hover:bg-muted disabled:opacity-30"
                          aria-label="아래로"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          onClick={() => removeMapping(idx)}
                          className="rounded px-1.5 text-xs text-red-500 hover:bg-red-50 hover:text-red-700"
                          aria-label="삭제"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={startCreate}
                className="rounded-md border px-4 py-2 text-sm hover:bg-muted"
              >
                초기화
              </button>
              <button
                type="submit"
                disabled={isPending || !name.trim()}
                className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {isPending ? '저장 중...' : editing ? '수정 저장' : '저장'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}

function ResultRow({ log, now }: { log: JobLogResult & { displayName: string }, now: number }) {
  const isCompleted = log.status === 'completed'
  const isFailed = log.status === 'failed'
  const isCancelled = log.status === 'cancelled'
  const isRunning = log.status === 'running'
  const isQueued = log.status === 'queued' || (!isCompleted && !isFailed && !isCancelled && !isRunning)
  const startedAt = log.startedAt ?? log.createdAt
  const elapsed = startedAt ? formatElapsed(now - new Date(startedAt).getTime()) : null

  return (
    <div className="flex items-start gap-3 py-3">
      <span className="mt-0.5 text-base">
        {isCompleted && '✅'}
        {isFailed && '❌'}
        {isCancelled && '⏹'}
        {(isRunning || isQueued) && (
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">{log.displayName}</p>
          {(isRunning || isQueued) && elapsed && (
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {elapsed}
            </span>
          )}
        </div>
        {isCompleted && (
          <>
            <p className="text-sm text-muted-foreground">
              주문 <span className="font-medium text-foreground">{formatOrderCollectResult(log)}</span>
            </p>
            {log.progressMessage && !parseSplitOrderCollectSummary(log) && (
              <p className="break-words text-xs text-muted-foreground">{log.progressMessage}</p>
            )}
          </>
        )}
        {isFailed && (
          <p className="break-words text-sm text-red-500">{log.errorMessage ?? '알 수 없는 오류'}</p>
        )}
        {isCancelled && <p className="text-sm text-muted-foreground">취소됨</p>}
        {isRunning && (
          <div className="space-y-0.5">
            <p className="text-sm text-muted-foreground">
              현재 단계: {log.progressMessage ?? '수집 중...'}
            </p>
            {elapsed && <p className="text-xs text-muted-foreground">경과 시간 {elapsed}</p>}
          </div>
        )}
        {isQueued && (
          <div className="space-y-0.5">
            <p className="text-sm text-muted-foreground">현재 단계: 대기 중...</p>
            {elapsed && <p className="text-xs text-muted-foreground">경과 시간 {elapsed}</p>}
          </div>
        )}
      </div>
    </div>
  )
}

interface OrderConfirmationPreviewResponse {
  dryRun: boolean
  detectedFormat?: string | null
  totalOrders?: number
  totalItems?: number
  wouldInsertOrders?: number
  wouldInsertItems?: number
  skippedOrders?: number
  skippedItems?: number
  inserted?: number
  insertedItems?: number
  insertedOrderIds?: string[]
  skipped?: number
  mappingSummary?: {
    mappedItems: number
    unmappedItems: number
    conflictItems: number
    mappedOrders: number
    partialMappedOrders: number
    unmappedOrders: number
    conflictOrders: number
    setItems: number
  }
  marketplaces?: Array<{
    marketplaceId: string
    marketplaceName: string
    orders: number
    items: number
    wouldInsertOrders: number
    skippedOrders: number
    mappedItems: number
    unmappedItems: number
    conflictItems: number
    setItems: number
  }>
  errors?: Array<{ row: number; message: string }>
  error?: string
}

function OrderConfirmationExcelUpload({
  onOpenManualMapping,
}: {
  onOpenManualMapping: (orderIds: string[], label: string | null) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<OrderConfirmationPreviewResponse | null>(null)
  const [importResult, setImportResult] = useState<OrderConfirmationPreviewResponse | null>(null)
  const [postImportUnmapped, setPostImportUnmapped] = useState<UnmappedOrderListResult | null>(null)
  const [postImportRematch, setPostImportRematch] = useState<ManualMappingRematchSummary | null>(null)
  const [loadingPostImport, setLoadingPostImport] = useState(false)
  const [rematchingPostImport, setRematchingPostImport] = useState(false)
  const [loading, setLoading] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const closeModal = () => {
    if (loading || committing || rematchingPostImport) return
    setSelectedFile(null)
    setPreview(null)
    setImportResult(null)
    setPostImportUnmapped(null)
    setPostImportRematch(null)
    setError(null)
  }

  const fetchPostImportUnmapped = async (orderIds: string[]) => {
    setLoadingPostImport(true)
    try {
      const params = new URLSearchParams({ limit: '200' })
      if (orderIds.length > 0) params.set('orderIds', orderIds.join(','))
      const res = await fetch(`/api/orders/manual-mapping/unmapped?${params.toString()}`, {
        cache: 'no-store',
      })
      if (res.ok) {
        const json = await res.json() as UnmappedOrderListResult
        setPostImportUnmapped(json)
      }
    } finally {
      setLoadingPostImport(false)
    }
  }

  const runPreview = async (file: File) => {
    setSelectedFile(file)
    setPreview(null)
    setImportResult(null)
    setPostImportUnmapped(null)
    setPostImportRematch(null)
    setError(null)
    setLoading(true)

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('marketplaceId', 'auto')
      formData.append('dryRun', 'true')

      const res = await fetch('/api/orders/import', { method: 'POST', body: formData })
      const data = await res.json() as OrderConfirmationPreviewResponse
      if (!res.ok) {
        setError(data.error || '파일 미리보기에 실패했습니다')
      } else {
        setPreview(data)
      }
    } catch {
      setError('미리보기 요청 중 네트워크 오류가 발생했습니다')
    } finally {
      setLoading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const runCommit = async () => {
    if (!selectedFile) return
    setCommitting(true)
    setError(null)

    try {
      const formData = new FormData()
      formData.append('file', selectedFile)
      formData.append('marketplaceId', 'auto')

      const res = await fetch('/api/orders/import', { method: 'POST', body: formData })
      const data = await res.json() as OrderConfirmationPreviewResponse
      if (!res.ok) {
        setError(data.error || '주문 등록에 실패했습니다')
      } else {
        setImportResult(data)
        const orderIds = Array.isArray(data.insertedOrderIds) ? data.insertedOrderIds : []
        await fetchPostImportUnmapped(orderIds)
      }
    } catch {
      setError('주문 등록 중 네트워크 오류가 발생했습니다')
    } finally {
      setCommitting(false)
    }
  }

  const runPostImportRematch = async () => {
    const readyOrderIds = Array.from(new Set(
      (postImportUnmapped?.items ?? [])
        .filter((item) => item.mappingState === 'ready')
        .map((item) => item.orderId),
    ))
    if (readyOrderIds.length === 0) return
    setRematchingPostImport(true)
    setError(null)
    try {
      const res = await fetch('/api/orders/manual-mapping/rematch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderIds: readyOrderIds, scope: 'batch' }),
      })
      const json = await res.json() as ManualMappingRematchSummary & { error?: string }
      if (!res.ok) {
        setError(json.error ?? '즉시 재매칭에 실패했습니다')
        return
      }
      setPostImportRematch(json)
      await fetchPostImportUnmapped(importResult?.insertedOrderIds ?? [])
    } catch {
      setError('즉시 재매칭 중 네트워크 오류가 발생했습니다')
    } finally {
      setRematchingPostImport(false)
    }
  }

  const openManualMappingFromResult = () => {
    const orderIds = importResult?.insertedOrderIds ?? []
    const label = selectedFile?.name ?? null
    setSelectedFile(null)
    setPreview(null)
    setImportResult(null)
    setPostImportUnmapped(null)
    setPostImportRematch(null)
    setError(null)
    onOpenManualMapping(orderIds, label)
  }

  const showModal = Boolean(selectedFile)

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) runPreview(file)
        }}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
        title="사방넷 주문서확정관리 다운로드 엑셀(.xlsx) 미리보기 및 신규 주문 등록"
      >
        주문서확정관리 엑셀
      </button>

      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={closeModal}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border bg-background shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-5 py-4">
              <div>
                <h2 className="text-base font-semibold">주문서확정관리 엑셀 업로드</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{selectedFile?.name}</p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                disabled={loading || committing}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                aria-label="닫기"
              >
                ×
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              {loading && (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                  <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
                  엑셀 구조 및 기존 매핑 사전 검증 중...
                </div>
              )}

              {error && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
                  {error}
                </div>
              )}

              {preview && !importResult && (
                <>
                  <div className="rounded-md border border-blue-200 bg-blue-50/60 px-3 py-2 text-[11px] text-blue-800">
                    신규(new) 상태로만 등록되며 기존 주문 덮어쓰기, CJ 택배 등록, 판매처 외부 API 호출은 실행되지 않습니다.
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-md border bg-muted/20 p-2.5">
                      <div className="text-[11px] text-muted-foreground">전체 대상</div>
                      <div className="mt-0.5 text-sm font-semibold">
                        {preview.totalOrders ?? 0}주문 / {preview.totalItems ?? 0}건
                      </div>
                    </div>
                    <div className="rounded-md border bg-emerald-50/60 p-2.5">
                      <div className="text-[11px] text-emerald-700">신규 등록 예정</div>
                      <div className="mt-0.5 text-sm font-semibold text-emerald-800">
                        {preview.wouldInsertOrders ?? 0}주문 / {preview.wouldInsertItems ?? 0}건
                      </div>
                    </div>
                    <div className="rounded-md border bg-muted/20 p-2.5">
                      <div className="text-[11px] text-muted-foreground">중복 스킵 예정</div>
                      <div className="mt-0.5 text-sm font-semibold">
                        {preview.skippedOrders ?? 0}주문 / {preview.skippedItems ?? 0}건
                      </div>
                    </div>
                    <div className="rounded-md border bg-amber-50/60 p-2.5">
                      <div className="text-[11px] text-amber-800">사전 매핑 가능</div>
                      <div className="mt-0.5 text-sm font-semibold text-amber-900">
                        {preview.mappingSummary?.mappedItems ?? 0}건 (미매핑 {preview.mappingSummary?.unmappedItems ?? 0}건)
                      </div>
                    </div>
                  </div>

                  {preview.mappingSummary && (
                    <div className="rounded-md border bg-muted/10 p-3 text-[11px] text-muted-foreground">
                      주문 기준 매핑 예상: 전체 매핑 {preview.mappingSummary.mappedOrders}주문 · 부분 매핑{' '}
                      {preview.mappingSummary.partialMappedOrders}주문 · 미매핑 {preview.mappingSummary.unmappedOrders}주문 · 충돌{' '}
                      {preview.mappingSummary.conflictOrders}주문 · 세트/복수구성 품목 {preview.mappingSummary.setItems}건
                    </div>
                  )}

                  {preview.marketplaces && preview.marketplaces.length > 0 && (
                    <div className="overflow-hidden rounded-md border">
                      <table className="w-full text-left text-[11px]">
                        <thead className="border-b bg-muted/40 text-muted-foreground">
                          <tr>
                            <th className="px-2.5 py-1.5 font-medium">쇼핑몰</th>
                            <th className="px-2.5 py-1.5 text-right font-medium">주문/건수</th>
                            <th className="px-2.5 py-1.5 text-right font-medium">매핑 가능</th>
                            <th className="px-2.5 py-1.5 text-right font-medium">미매핑</th>
                            <th className="px-2.5 py-1.5 text-right font-medium">중복 스킵</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {preview.marketplaces.map((row) => (
                            <tr key={row.marketplaceId}>
                              <td className="px-2.5 py-1.5 font-medium">{row.marketplaceName}</td>
                              <td className="px-2.5 py-1.5 text-right">
                                {row.orders} / {row.items}
                              </td>
                              <td className="px-2.5 py-1.5 text-right text-emerald-700">{row.mappedItems}</td>
                              <td className="px-2.5 py-1.5 text-right text-amber-700">{row.unmappedItems}</td>
                              <td className="px-2.5 py-1.5 text-right text-muted-foreground">{row.skippedOrders}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {preview.errors && preview.errors.length > 0 && (
                    <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
                      <p className="font-medium">파싱 오류 {preview.errors.length}건</p>
                      <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto text-[11px]">
                        {preview.errors.slice(0, 10).map((err, idx) => (
                          <li key={idx}>
                            {err.row > 0 ? `행 ${err.row}: ` : ''}
                            {err.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}

              {importResult && (
                <div className="space-y-3">
                  <div className="space-y-2 rounded-md border border-emerald-200 bg-emerald-50/50 p-4">
                    <p className="text-sm font-semibold text-emerald-800">신규 주문 등록 완료</p>
                    <p className="text-xs text-emerald-900">
                      신규 등록: {importResult.inserted ?? 0}주문 ({importResult.insertedItems ?? 0}건) · 중복 스킵:{' '}
                      {importResult.skipped ?? 0}주문 ({importResult.skippedItems ?? 0}건)
                    </p>
                    {importResult.errors && importResult.errors.length > 0 && (
                      <p className="text-xs text-red-600">오류 {importResult.errors.length}건 발생</p>
                    )}
                  </div>

                  {loadingPostImport ? (
                    <div className="rounded-md border bg-muted/20 p-3 text-xs text-muted-foreground">
                      방금 등록된 주문의 매핑/미매핑 상태를 확인하는 중...
                    </div>
                  ) : postImportUnmapped ? (
                    <div className="space-y-2.5 rounded-md border border-amber-200 bg-amber-50/50 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-amber-950">
                          업로드 후 세트 분리 · 매핑 현황 (고객 개인정보 제외)
                        </span>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="rounded bg-white px-2 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
                            즉시 재매칭 가능 {postImportUnmapped.summary.readyToRematchOrders}주문
                          </span>
                          <span className="rounded bg-white px-2 py-0.5 text-amber-800 ring-1 ring-amber-200">
                            수동 매핑 필요 {postImportUnmapped.summary.needsManualMappingItems}건
                          </span>
                          <span className="rounded bg-white px-2 py-0.5 text-red-700 ring-1 ring-red-200">
                            충돌 감지 {postImportUnmapped.summary.conflictItems}건
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] text-amber-900">
                        세트 주문은 매핑 전에 먼저 구성품과 수량으로 분리(미확정은 보류)한 뒤 분리된 구성품을 매핑해 주세요.
                      </p>

                      {postImportRematch && (
                        <div className="rounded border border-emerald-200 bg-white px-3 py-2 text-[11px] text-emerald-900">
                          즉시 재매칭 결과: 성공 <strong>{postImportRematch.matchedOrders}주문</strong> · 실패{' '}
                          <strong>{postImportRematch.failedOrders}주문</strong> · 잔여 미매핑{' '}
                          <strong>{postImportRematch.remainingUnmappedOrders}주문</strong>
                        </div>
                      )}

                      {postImportUnmapped.items.filter((row) => row.mappingState !== 'ready').length > 0 && (
                        <div className="max-h-40 overflow-auto rounded border bg-white">
                          <table className="w-full text-left text-[11px]">
                            <thead className="border-b bg-muted/40 text-muted-foreground">
                              <tr>
                                <th className="px-2 py-1 font-medium">쇼핑몰</th>
                                <th className="px-2 py-1 font-medium">주문번호</th>
                                <th className="px-2 py-1 font-medium">원본 상품명 / 옵션</th>
                                <th className="px-2 py-1 text-right font-medium">수량</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y">
                              {postImportUnmapped.items
                                .filter((row) => row.mappingState !== 'ready')
                                .slice(0, 8)
                                .map((row) => (
                                  <tr key={row.orderItemId}>
                                    <td className="px-2 py-1">{row.marketplaceName}</td>
                                    <td className="px-2 py-1 font-mono text-[10px]">{row.marketplaceOrderId}</td>
                                    <td className="px-2 py-1">
                                      <div className="truncate font-medium">{row.productName}</div>
                                      {row.optionText && (
                                        <div className="truncate text-[10px] text-muted-foreground">{row.optionText}</div>
                                      )}
                                    </td>
                                    <td className="px-2 py-1 text-right tabular-nums">{row.quantity}</td>
                                  </tr>
                                ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-muted/20 px-5 py-3">
              <button
                type="button"
                onClick={closeModal}
                disabled={loading || committing || rematchingPostImport}
                className="rounded-md border bg-white px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
              >
                닫기
              </button>
              {importResult ? (
                <>
                  {postImportUnmapped && postImportUnmapped.summary.readyToRematchOrders > 0 && (
                    <button
                      type="button"
                      onClick={() => void runPostImportRematch()}
                      disabled={rematchingPostImport}
                      className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {rematchingPostImport
                        ? '재매칭 중...'
                        : `매핑 가능 건 즉시 재매칭 (${postImportUnmapped.summary.readyToRematchOrders}주문)`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={openManualMappingFromResult}
                    className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700"
                  >
                    세트 분리 · 수동 매핑 열기
                  </button>
                  <Link
                    href="/orders?status=new"
                    className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    신규 주문·매핑 화면으로 이동
                  </Link>
                </>
              ) : (
                <button
                  type="button"
                  onClick={runCommit}
                  disabled={loading || committing || !preview || (preview.wouldInsertOrders ?? 0) === 0}
                  className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {committing
                    ? '등록 중...'
                    : `신규 주문 등록 (${preview?.wouldInsertOrders ?? 0}주문 / ${preview?.wouldInsertItems ?? 0}건)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
