'use client'

import { useEffect, useId, useMemo, useState, useTransition } from 'react'
import { ChevronLeft, ChevronRight, ClipboardList, ExternalLink, Pencil, Plus, Save, Tag, WandSparkles, X } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { purchaseMasterPriceKeys } from '@/lib/purchasing/purchase-price-comparison'
import { groupCostItemFields } from './cost-item-field-groups'
import {
  isDiscontinuedPurchasingStatus,
  PURCHASING_ITEM_STATUS_LABELS,
} from '@/lib/purchasing/purchase-delay'

import type { ShipmentCostHistoryRow } from '@/lib/purchasing/shipment-cost-store'
import {
  COST_IMPORT_CONFIRM_STATUS_LABELS,
  COST_IMPORT_LOADING_TYPE_LABELS,
  type CostImportSkuTimelineEntry,
} from '@/lib/costs/cost-import-types'

export type CostEditableRow = {
  hasCustomsDutyHistory?: boolean
  id: string
  data: Record<string, string | null>
  purchaseUrlVerificationStatus?: 'confirm_required' | null
  purchasingStatus?: string | null
  purchasingStatusNote?: string | null
  shipmentCostHistory?: ShipmentCostHistoryRow[]
  costImportHistory?: CostImportSkuTimelineEntry[]
  updatedAt: string
}

type TableColumn =
  | { type: 'data'; header: string }
  | { type: 'collapse'; group: 'warehouse' | 'extra'; label: string }
  | { type: 'purchasingStatus' }
  | { type: 'updatedAt' }
  | { type: 'purchaseUrl' }

const PURCHASE_URL_HEADER = '구매 URL'
const UPDATED_AT_HEADER = '최근 반영일'
const WAREHOUSE_GROUP = {
  label: '창고/상품정보',
  start: '한국창고기준 위치',
  end: '특이사항',
}
const EXTRA_GROUP = {
  label: '구분/반영',
  start: '품목구분',
}

function purchaseHref(value: string | null | undefined) {
  const trimmed = value?.trim()
  if (!trimmed) return null
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

function emptyDraft(headers: readonly string[]) {
  return Object.fromEntries(headers.map((header) => [header, '']))
}

function itemFieldLabel(header: string) {
  return header === purchaseMasterPriceKeys.shipping ? '개당 배송비(元)' : header
}

export function CostsEditableTable({
  headers,
  rows,
  onSelectionChange,
}: {
  headers: readonly string[]
  rows: CostEditableRow[]
  onSelectionChange?: (rows: CostEditableRow[]) => void
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const activeSort = searchParams.get('sort')
  const descending = searchParams.get('direction') === 'desc'

  function sortHeader(key: string, label: string) {
    return <button type="button" className="inline-flex items-center gap-1 whitespace-nowrap hover:underline" onClick={() => {
      const params = new URLSearchParams(searchParams.toString())
      params.set('sort', key)
      params.set('direction', activeSort === key && !descending ? 'desc' : 'asc')
      params.delete('page')
      router.push(`${pathname}?${params}`, { scroll: false })
    }}>{label}<span aria-hidden="true">{activeSort === key ? descending ? '↓' : '↑' : '↕'}</span></button>
  }

  function sortState(key: string) {
    return activeSort === key ? descending ? 'descending' as const : 'ascending' as const : undefined
  }
  const [editingRow, setEditingRow] = useState<CostEditableRow | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [openGroups, setOpenGroups] = useState({ warehouse: false, extra: false })
  const [expandedEditGroups, setExpandedEditGroups] = useState<Set<string>>(new Set())
  const editGroupsId = useId()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [isPending, startTransition] = useTransition()
  const codeHeader = headers[0]
  const nameHeader = headers[1]

  const editFieldGroups = useMemo(() => groupCostItemFields(headers), [headers])

  const tableColumns = useMemo<TableColumn[]>(() => {
    const columns: TableColumn[] = []
    const warehouseStart = headers.indexOf(WAREHOUSE_GROUP.start)
    const warehouseEnd = headers.indexOf(WAREHOUSE_GROUP.end)
    const extraStart = headers.indexOf(EXTRA_GROUP.start)

    for (let index = 0; index < headers.length; index += 1) {
      const header = headers[index]
      if (header === PURCHASE_URL_HEADER) continue
      if (!openGroups.warehouse && index === warehouseStart && warehouseEnd >= warehouseStart) {
        columns.push({ type: 'collapse', group: 'warehouse', label: WAREHOUSE_GROUP.label })
        index = warehouseEnd
        continue
      }
      if (!openGroups.extra && index === extraStart) {
        columns.push({ type: 'collapse', group: 'extra', label: EXTRA_GROUP.label })
        break
      }
      columns.push({ type: 'data', header })
    }

    columns.push({ type: 'purchasingStatus' })
    columns.push({ type: 'updatedAt' })
    columns.push({ type: 'purchaseUrl' })
    return columns
  }, [headers, openGroups.extra, openGroups.warehouse])

  const selectableRows = useMemo(
    () => rows.filter((row) => !isDiscontinuedPurchasingStatus(row.purchasingStatus)),
    [rows],
  )
  const selectedRows = useMemo(
    () => selectableRows.filter((row) => selectedIds.has(row.id)),
    [selectableRows, selectedIds],
  )
  const allRowsSelected = selectableRows.length > 0 && selectableRows.every((row) => selectedIds.has(row.id))

  useEffect(() => {
    onSelectionChange?.(selectedRows)
  }, [onSelectionChange, selectedRows])

  function toggleRowSelection(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAllRows() {
    setSelectedIds(allRowsSelected ? new Set() : new Set(selectableRows.map((row) => row.id)))
  }

  function openEdit(row: CostEditableRow) {
    setIsCreating(false)
    setEditingRow(row)
    setDraft(Object.fromEntries(headers.map((header) => [header, row.data[header] ?? ''])))
    setMessage(null)
    setExpandedEditGroups(new Set(editFieldGroups.filter((group) => group.initiallyOpen).map((group) => group.id)))
  }

  function openCreate() {
    setIsCreating(true)
    setEditingRow(null)
    setDraft(emptyDraft(headers))
    setMessage(null)
    setExpandedEditGroups(new Set(editFieldGroups.filter((group) => group.initiallyOpen).map((group) => group.id)))
  }

  function openDetailPageWorkflow() {
    if (!editingRow) return
    const params = new URLSearchParams({
      itemId: editingRow.id,
      sku: draft[codeHeader] || '',
      name: draft[nameHeader] || '',
      option: draft['규격정보'] || '',
      purchaseUrl: draft[PURCHASE_URL_HEADER] || '',
      material: draft['재질'] || '',
      size: draft['제품크기'] || '',
      manufacturer: draft['제조사'] || '',
      weight: draft['무게'] || '',
      country: draft['제조국'] || '',
      capacity: draft['용량'] || '',
    })
    router.push(`/operations/detail-pages?${params.toString()}`)
  }

  function openPurchaseReview() {
    if (!editingRow) return
    const params = new URLSearchParams({
      purchaseSku: draft[codeHeader] || '',
      purchaseName: draft[nameHeader] || '',
      purchaseOption: draft['규격정보'] || '',
    })
    router.push(`/purchasing/purchases?${params.toString()}`)
  }

  function openPriceTable() {
    if (!editingRow) return
    router.push(`/analytics/price-table?q=${encodeURIComponent(draft[codeHeader] || '')}`)
  }

  function close() {
    if (isPending) return
    setEditingRow(null)
    setIsCreating(false)
    setDraft({})
    setMessage(null)
  }

  function save() {
    if (!editingRow && !isCreating) return
    setMessage(null)
    startTransition(async () => {
      const response = await fetch(isCreating ? '/api/purchasing/items' : `/api/purchasing/items/${editingRow!.id}`, {
        method: isCreating ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: Object.fromEntries(headers.map((header) => [header, draft[header] ?? null])),
        }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setMessage(body.error ?? (isCreating ? '품목 추가에 실패했습니다.' : '품목 수정에 실패했습니다.'))
        return
      }
      setEditingRow(null)
      setIsCreating(false)
      setDraft({})
      router.refresh()
    })
  }

  function toggleGroup(group: keyof typeof openGroups) {
    setOpenGroups((current) => ({ ...current, [group]: !current[group] }))
  }

  function renderHeader(header: string) {
    if (header === WAREHOUSE_GROUP.start) {
      return (
        <HeaderToggle label={header} titleControl={sortHeader(header, itemFieldLabel(header))} expanded={openGroups.warehouse} onToggle={() => toggleGroup('warehouse')} />
      )
    }
    if (header === EXTRA_GROUP.start) {
      return (
        <HeaderToggle label={header} titleControl={sortHeader(header, itemFieldLabel(header))} expanded={openGroups.extra} onToggle={() => toggleGroup('extra')} />
      )
    }
    return sortHeader(header, itemFieldLabel(header))
  }

  function renderCell(row: CostEditableRow, header: string) {
    const value = row.data[header]
    if (header === '검역대상 여부' && row.hasCustomsDutyHistory) {
      return <span className="inline-flex flex-wrap items-center gap-1">
        {value && <span>{value}</span>}
        <span className="rounded border border-amber-200 bg-amber-50 px-1.5 text-xs text-amber-900">관세 이력 있음</span>
      </span>
    }
    if (header !== PURCHASE_URL_HEADER) {
      if (!value) return '-'
      const isProductIdentity = header === codeHeader || header === nameHeader || header === '중국어 상품명' || header === '규격정보' || header === '옵션명'
      return isProductIdentity ? <span data-no-translate>{value}</span> : value
    }

    if (row.purchaseUrlVerificationStatus === 'confirm_required') {
      return <span className="inline-flex rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">확인 필요</span>
    }

    const href = purchaseHref(value)
    if (!href) return '-'

    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium text-primary hover:bg-muted"
        onClick={(event) => event.stopPropagation()}
        title={value ?? undefined}
      >
        <span className="truncate">{value}</span>
        <ExternalLink className="size-3 shrink-0" />
      </a>
    )
  }

  function renderPurchasingStatus(row: CostEditableRow) {
    const status = row.purchasingStatus ?? 'active'
    const label = status in PURCHASING_ITEM_STATUS_LABELS
      ? PURCHASING_ITEM_STATUS_LABELS[status as keyof typeof PURCHASING_ITEM_STATUS_LABELS]
      : status
    const className = status === 'discontinued'
      ? 'border-red-200 bg-red-50 text-red-700'
      : status === 'active'
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
        : 'border-amber-200 bg-amber-50 text-amber-800'

    return (
      <div className="min-w-[120px] space-y-1">
        <span className={`inline-flex rounded-md border px-2 py-1 text-xs font-medium ${className}`}>{label}</span>
        {row.purchasingStatusNote ? <div className="max-w-[220px] truncate text-[11px] text-muted-foreground" title={row.purchasingStatusNote}>{row.purchasingStatusNote}</div> : null}
      </div>
    )
  }

  const modalOpen = isCreating || editingRow

  return (
    <>
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={openCreate}>
          <Plus />
          품목 추가
        </Button>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <table className="min-w-full table-auto text-sm">
          <thead className="sticky top-0 z-[1] bg-muted">
            <tr className="border-b">
              <th className="w-10 px-3 py-2.5 text-center">
                <input
                  type="checkbox"
                  checked={allRowsSelected}
                  onChange={toggleAllRows}
                  aria-label="현재 페이지 품목 전체 선택"
                  className="size-4 accent-foreground"
                />
              </th>
              {tableColumns.map((column, index) => {
                if (column.type === 'collapse') {
                  return (
                    <CollapsedHeader
                      key={`${column.group}-${index}`}
                      label={column.label}
                      onToggle={() => toggleGroup(column.group)}
                    />
                  )
                }
                if (column.type === 'updatedAt') {
                  return <th key="updated-at" aria-sort={sortState('updatedAt')} className="whitespace-nowrap px-3 py-2.5 text-left font-medium">{sortHeader('updatedAt', UPDATED_AT_HEADER)}</th>
                }
                if (column.type === 'purchasingStatus') {
                  return <th key="purchasing-status" aria-sort={sortState('purchasingStatus')} className="w-[150px] px-3 py-2.5 text-left font-medium">{sortHeader('purchasingStatus', '발주 상태')}</th>
                }
                if (column.type === 'purchaseUrl') {
                  return <th key="purchase-url" aria-sort={sortState(PURCHASE_URL_HEADER)} className="w-[240px] px-3 py-2.5 text-left font-medium">{sortHeader(PURCHASE_URL_HEADER, PURCHASE_URL_HEADER)}</th>
                }
                return (
                  <th key={column.header} aria-sort={sortState(column.header)} className={headerClassName(column.header)}>
                    {renderHeader(column.header)}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={tableColumns.length + 1} className="h-40 text-center text-muted-foreground">
                  표시할 품목이 없습니다. ESA009M 양식을 업로드하거나 품목을 추가해주세요.
                </td>
              </tr>
            ) : rows.map((row) => (
              <tr
                key={row.id}
                className="cursor-pointer border-b hover:bg-muted/40 focus-within:bg-muted/40"
                onClick={() => openEdit(row)}
              >
                <td className="w-10 px-3 py-2 text-center align-top">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(row.id)}
                    onChange={() => toggleRowSelection(row.id)}
                    onClick={(event) => event.stopPropagation()}
                    aria-label={`${row.data[nameHeader] || row.data[codeHeader] || '품목'} 선택`}
                    disabled={isDiscontinuedPurchasingStatus(row.purchasingStatus)}
                    title={isDiscontinuedPurchasingStatus(row.purchasingStatus) ? '단종 품목은 발주검토에 추가할 수 없습니다.' : undefined}
                    className="size-4 accent-foreground disabled:cursor-not-allowed"
                  />
                </td>
                {tableColumns.map((column, index) => {
                  if (column.type === 'collapse') return <CollapsedCell key={`${row.id}-${column.group}-${index}`} />
                  if (column.type === 'purchasingStatus') {
                    return <td key={`${row.id}-purchasing-status`} className="px-3 py-2 align-top">{renderPurchasingStatus(row)}</td>
                  }
                  if (column.type === 'updatedAt') {
                    return (
                      <td key={`${row.id}-updated-at`} className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {formatUpdatedAt(row.updatedAt)}
                      </td>
                    )
                  }
                  if (column.type === 'purchaseUrl') {
                    return (
                      <td
                        key={`${row.id}-purchase-url`}
                        className="max-w-[280px] px-3 py-2 align-top"
                        title={row.data[PURCHASE_URL_HEADER] ?? undefined}
                      >
                        {renderCell(row, PURCHASE_URL_HEADER)}
                      </td>
                    )
                  }
                  return (
                    <td
                      key={`${row.id}-${column.header}`}
                      className={`px-3 py-2 align-top ${cellClassName(column.header, nameHeader)}`}
                      title={row.data[column.header] ?? undefined}
                    >
                      {renderCell(row, column.header)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" role="dialog" aria-modal="true">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-md border bg-background shadow-xl">
            <div className="flex shrink-0 items-center justify-between border-b px-4 py-3">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  {isCreating ? <Plus className="size-4" /> : <Pencil className="size-4" />}
                  {isCreating ? '품목 추가' : '품목 수정'}
                </h2>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {draft[codeHeader] ? <span data-no-translate>{draft[codeHeader]}</span> : '새 품목'} · {draft[nameHeader] ? <span data-no-translate>{draft[nameHeader]}</span> : '품목명'}
                </p>
              </div>
              <Button type="button" variant="ghost" size="icon-sm" onClick={close} aria-label="닫기">
                <X />
              </Button>
            </div>

            <div className="min-h-0 space-y-3 overflow-y-auto p-4">
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setExpandedEditGroups(new Set(editFieldGroups.map((group) => group.id)))}>전체 펼치기</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setExpandedEditGroups(new Set())}>전체 접기</Button>
              </div>
              {editingRow && <ShipmentCostHistory row={editingRow} />}
              {editFieldGroups.map((group) => {
                const expanded = expandedEditGroups.has(group.id)
                const panelId = `${editGroupsId}-${group.id}`
                return <section key={group.id} className="overflow-hidden rounded-md border">
                  <button type="button" aria-label={group.title} aria-expanded={expanded} aria-controls={panelId}
                    className="flex w-full items-center gap-2 bg-muted/40 px-3 py-2.5 text-left text-sm font-semibold hover:bg-muted/70"
                    onClick={() => setExpandedEditGroups((current) => {
                      const next = new Set(current)
                      if (next.has(group.id)) next.delete(group.id)
                      else next.add(group.id)
                      return next
                    })}>
                    <ChevronRight className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    <span>{group.title}</span>
                    <span aria-hidden className="ml-auto rounded bg-background px-1.5 py-0.5 text-xs font-normal text-muted-foreground">{group.headers.length}</span>
                  </button>
                  <div id={panelId} role="region" aria-label={group.title} hidden={!expanded}>
                    <div className="grid gap-3 border-t p-3 md:grid-cols-2 xl:grid-cols-3">
                      {group.headers.map((header) => (
                        <div key={header} className="space-y-1">
                          <span className="flex items-center justify-between text-xs font-medium text-muted-foreground"><label htmlFor={`purchasing-field-${header.replaceAll(' ', '-')}`}>{itemFieldLabel(header)}</label>{header === '중국어 상품명' && draft[header] ? <button type="button" aria-label="중국어명 삭제" disabled={isPending} className="text-red-600 hover:underline" onClick={() => setDraft((current) => ({ ...current, [header]: '' }))}>중국어명 삭제</button> : null}</span>
                          <Input
                            id={`purchasing-field-${header.replaceAll(' ', '-')}`}
                            aria-label={itemFieldLabel(header)}
                            maxLength={header === '중국어 상품명' ? 1000 : undefined}
                            type={header === PURCHASE_URL_HEADER ? 'url' : header === '검역만료일' ? 'date' : 'text'}
                            value={draft[header] ?? ''}
                            disabled={!isCreating && header === codeHeader}
                            onChange={(event) => setDraft((current) => ({ ...current, [header]: event.target.value }))}
                            className={header === codeHeader ? 'font-mono text-xs' : 'text-xs'}
                            required={isCreating && (header === codeHeader || header === nameHeader)}
                          />
                        </div>
                      ))}
                      {group.id === 'basic' && !isCreating && editingRow ? (
                        <div className="space-y-1">
                          <span className="text-xs font-medium text-muted-foreground">발주 상태</span>
                          <div>{renderPurchasingStatus(editingRow)}</div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </section>
              })}
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                {!isCreating ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={openPurchaseReview}
                      disabled={isPending || isDiscontinuedPurchasingStatus(editingRow?.purchasingStatus)}
                      title={isDiscontinuedPurchasingStatus(editingRow?.purchasingStatus) ? '단종 품목은 발주검토에 추가할 수 없습니다.' : undefined}
                    >
                      <ClipboardList />
                      발주검토로
                    </Button>
                    <Button type="button" variant="outline" onClick={openDetailPageWorkflow} disabled={isPending}>
                      <WandSparkles />
                      상세페이지 제작
                    </Button>
                    <Button type="button" variant="outline" onClick={openPriceTable} disabled={isPending}>
                      <Tag />
                      판매가 검토
                    </Button>
                  </>
                ) : null}
                <p className="truncate text-xs text-destructive">{message}</p>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={close} disabled={isPending}>취소</Button>
                <Button type="button" onClick={save} disabled={isPending}>
                  <Save />
                  {isPending ? '저장 중' : '저장'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

function HeaderToggle({
  label,
  titleControl,
  expanded,
  onToggle,
}: {
  label: string
  titleControl: React.ReactNode
  expanded: boolean
  onToggle: () => void
}) {
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className="inline-flex size-6 items-center justify-center rounded border bg-background hover:bg-muted"
        onClick={onToggle}
        aria-label={`${label} 접기`}
      >
        {expanded ? <ChevronLeft className="size-3.5" /> : <ChevronRight className="size-3.5" />}
      </button>
      {titleControl}
    </span>
  )
}

function CollapsedHeader({ label, onToggle }: { label: string; onToggle: () => void }) {
  return (
    <th className="w-9 border-x bg-muted/70 px-1 py-2 text-center align-middle">
      <button
        type="button"
        className="mx-auto flex h-24 w-7 items-center justify-center rounded border bg-background text-[11px] font-medium hover:bg-muted"
        onClick={onToggle}
        aria-label={`${label} 펼치기`}
        title={`${label} 펼치기`}
      >
        <span className="flex rotate-90 items-center gap-1 whitespace-nowrap">
          <ChevronRight className="size-3" />
          {label}
        </span>
      </button>
    </th>
  )
}

function CollapsedCell() {
  return <td className="w-9 border-x bg-muted/20 px-1" />
}

function headerClassName(header: string) {
  const base = 'whitespace-nowrap px-3 py-2.5 text-left font-medium'
  if (header === '품목코드') return `${base} w-28`
  if (header === '중국어 상품명') return `${base} w-[220px]`
  if (header === '품목명') return `${base} w-[260px]`
  if (header === PURCHASE_URL_HEADER) return `${base} w-20`
  return base
}

function cellClassName(header: string, nameHeader: string) {
  if (header === '중국어 상품명') return 'w-[220px] min-w-[180px] whitespace-normal'
  if (header === nameHeader) return 'w-[260px] min-w-[220px] whitespace-normal font-medium'
  if (header === '품목코드') return 'w-28 whitespace-nowrap font-mono text-xs text-muted-foreground'
  if (header === PURCHASE_URL_HEADER) return 'w-20 whitespace-nowrap'
  return 'whitespace-nowrap'
}

function formatUpdatedAt(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const valueFor = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ''
  return `${valueFor('year')}-${valueFor('month')}-${valueFor('day')} ${valueFor('hour')}:${valueFor('minute')}`
}

function ShipmentCostHistory({ row }: { row: CostEditableRow }) {
  const history = row.shipmentCostHistory ?? []
  const importHistory = row.costImportHistory ?? []
  const works = Number((row.data['works 신규 원가'] || row.data['works 기존 원가'] || '').replaceAll(',', ''))
  const latest = history[0]
  const delta = works > 0 && latest ? (latest.unitCost - works) / works : null
  const format = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
  return <details className="space-y-2 rounded-md border p-3 text-sm" open={Boolean(latest || importHistory.length > 0)}>
    <summary className="cursor-pointer font-semibold">회차별 원가{importHistory.length > 0 ? ` (수입원가 ${importHistory.length}건)` : ''}</summary>
    <p>웍스 기준 원가 {works > 0 ? `${format.format(works)}원` : '미입력'}</p>
    {latest && delta === null && <p className="text-amber-700">웍스 원가를 입력할지 검토해주세요.</p>}
    {delta !== null && Math.abs(delta) >= 0.05 && <p className="text-amber-700">
      최근 회차 원가가 웍스 원가보다 {format.format(Math.abs(delta) * 100)}% {delta > 0 ? '높습니다' : '낮습니다'}. 원가 입력값과 웍스 원가 수정 여부를 확인해주세요.
    </p>}
    {importHistory.length > 0 && (
      <div className="space-y-1.5 rounded border bg-muted/20 p-2 text-xs">
        <div className="font-semibold text-foreground">회차별 수입원가 변동 타임라인</div>
        <div className="overflow-auto">
          <table className="w-full whitespace-nowrap text-left">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-1 pr-3">입고일</th>
                <th className="py-1 pr-3">회차</th>
                <th className="py-1 pr-3">적재방식</th>
                <th className="py-1 pr-3 text-right">수량</th>
                <th className="py-1 pr-3 text-right">산출원가</th>
                <th className="py-1 pr-3 text-right">증감률</th>
                <th className="py-1 text-right">확정상태</th>
              </tr>
            </thead>
            <tbody>
              {importHistory.map((entry) => (
                <tr key={entry.itemId} className="border-t">
                  <td className="py-1 pr-3">{entry.arrivalDate ?? '-'}</td>
                  <td className="py-1 pr-3 font-mono">{entry.batchCode}</td>
                  <td className="py-1 pr-3">{COST_IMPORT_LOADING_TYPE_LABELS[entry.loadingType]}</td>
                  <td className="py-1 pr-3 text-right">{format.format(entry.quantity)}</td>
                  <td className="py-1 pr-3 text-right font-semibold">{format.format(entry.calculatedUnitCostKrw)}원</td>
                  <td className="py-1 pr-3 text-right">
                    {entry.diffPct != null ? `${entry.diffPct > 0 ? '+' : ''}${entry.diffPct.toFixed(1)}%` : '신상'}
                  </td>
                  <td className="py-1 text-right">{COST_IMPORT_CONFIRM_STATUS_LABELS[entry.confirmStatus]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )}
    {latest ? <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left">
      <thead><tr><th>기준일</th><th>B/L</th><th>수량</th><th>단위원가</th></tr></thead>
      <tbody>{history.map((entry, index) => <tr key={index} className="border-t">
        <td>{entry.date}</td><td>{entry.bl}</td><td>{format.format(entry.quantity)}</td><td>{format.format(entry.unitCost)}원</td>
      </tr>)}</tbody>
    </table></div> : importHistory.length === 0 ? <p className="text-muted-foreground">확정된 회차 원가가 없습니다.</p> : null}
  </details>
}
