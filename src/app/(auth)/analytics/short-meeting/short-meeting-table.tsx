'use client'

import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { ArrowDown, ArrowUp, ArrowUpDown, Maximize2, Search, X } from 'lucide-react'
import type { ShortMeetingRow } from '@/lib/analytics/short-meeting'

type SortKey = 'sku' | 'productName' | 'firstQuantity' | 'secondQuantity' | 'todayOutbound' | 'currentStock' | 'stockAfterOutbound' | 'averageDailyOutbound' | 'monthOutbound' | 'outOfStock' | 'chinaStock' | 'chinaShipmentDate' | 'chinaOrderStatus' | 'chinaOrderDate'
type SortDirection = 'ascending' | 'descending'
export type ShortMeetingTotalDetails = {
  quantities: Record<string, { firstQuantity: number | null; secondQuantity: number | null }>
  firstAvailable: boolean
  secondAvailable: boolean
}
const collator = new Intl.Collator('ko-KR', { numeric: true, sensitivity: 'base' })
const SORT_OPTIONS: Array<{ key: SortKey; label: string }> = [
  { key: 'sku', label: '품목코드' }, { key: 'productName', label: '상품명 / 옵션' },
  { key: 'todayOutbound', label: '당일 출고수량' }, { key: 'currentStock', label: '국내 현재고' },
  { key: 'stockAfterOutbound', label: '출고 후 재고' }, { key: 'averageDailyOutbound', label: '평균 출고수량' },
  { key: 'monthOutbound', label: '당월 출고수량' }, { key: 'outOfStock', label: '품절리스트' },
  { key: 'chinaStock', label: '중국재고' }, { key: 'chinaShipmentDate', label: '중국출고날짜' },
  { key: 'chinaOrderStatus', label: '발주 상태' }, { key: 'chinaOrderDate', label: '발주날짜' },
]

function sortValue(row: ShortMeetingRow, key: SortKey, sheetStatus: 'available' | 'unavailable', totalDetails?: ShortMeetingTotalDetails): string | number | null {
  if (key === 'productName') return `${row.productName} ${row.optionName}`
  if (key === 'firstQuantity' || key === 'secondQuantity') return totalDetails?.quantities[row.sku]?.[key] ?? null
  if (totalDetails && row.inventoryKnown === false && (key === 'currentStock' || key === 'stockAfterOutbound')) return null
  if (totalDetails && (!totalDetails.firstAvailable || !totalDetails.secondAvailable) && (key === 'todayOutbound' || key === 'stockAfterOutbound')) return null
  if (key === 'outOfStock' && sheetStatus === 'unavailable') return null
  const value = row[key]
  if (typeof value === 'string' && (!value.trim() || value.trim() === '-')) return null
  if ((key === 'chinaShipmentDate' || key === 'chinaOrderDate') && typeof value === 'string') {
    const dates = value.match(/\d{4}-\d{2}-\d{2}/g)
    if (dates?.length) return dates.reduce((latest, date) => date > latest ? date : latest)
  }
  return value
}

export function ShortMeetingTable({ rows, sheetStatus, totalDetails, onProductSelect, expanded: controlledExpanded, onExpandedChange, fullscreenTab, onFullscreenTabChange, fullscreenOriginal, returnFocus }: { rows: ShortMeetingRow[]; sheetStatus: 'available' | 'unavailable'; totalDetails?: ShortMeetingTotalDetails; onProductSelect?: (row: ShortMeetingRow, inFullscreen: boolean) => void; expanded?: boolean; onExpandedChange?: (open: boolean) => void; fullscreenTab?: 'products' | 'original'; onFullscreenTabChange?: (tab: 'products' | 'original') => void; fullscreenOriginal?: React.ReactNode; returnFocus?: () => HTMLElement | null }) {
  const [search, setSearch] = useState('')
  const [localExpanded, setLocalExpanded] = useState(false)
  const expanded = controlledExpanded ?? localExpanded
  const setExpanded = onExpandedChange ?? setLocalExpanded
  const fullscreenId = useId()
  const [riskOnly, setRiskOnly] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; direction: SortDirection } | null>(null)
  const incomplete = Boolean(totalDetails && (!totalDetails.firstAvailable || !totalDetails.secondAvailable))
  const hasUnknownInventory = Boolean(totalDetails && rows.some((row) => row.inventoryKnown === false))
  function needsAverageReview(row: ShortMeetingRow) {
    return Boolean(totalDetails && !incomplete && row.inventoryKnown !== false && row.stockAfterOutbound > 0 && row.averageDailyOutbound <= 0 && row.todayOutbound > 0)
  }
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase()
    const result = rows.filter((row) => (!riskOnly || incomplete || (totalDetails && row.inventoryKnown === false) || (totalDetails && sheetStatus === 'available' && row.outOfStock) || (totalDetails && row.inventoryKnown !== false && row.stockAfterOutbound > 0 && row.averageDailyOutbound <= 0 && row.todayOutbound > 0) || row.stockStatus !== 'normal') && (!term || [row.sku, row.productName, row.optionName].some((value) => value.toLocaleLowerCase().includes(term))))
    if (!sort) return result
    return result.sort((a, b) => {
      const left = sortValue(a, sort.key, sheetStatus, totalDetails)
      const right = sortValue(b, sort.key, sheetStatus, totalDetails)
      if (left == null) return right == null ? 0 : 1
      if (right == null) return -1
      const compared = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right))
      return sort.direction === 'ascending' ? compared : -compared
    })
  }, [rows, search, riskOnly, sort, sheetStatus, totalDetails, incomplete])

  const sortOptions = totalDetails ? [
    ...SORT_OPTIONS.slice(0, 2),
    { key: 'firstQuantity' as const, label: '1차 출고수량' },
    { key: 'secondQuantity' as const, label: '2차 출고수량' },
    ...SORT_OPTIONS.slice(2),
  ] : SORT_OPTIONS

  function roundQuantity(row: ShortMeetingRow, key: 'firstQuantity' | 'secondQuantity') {
    const quantity = totalDetails?.quantities[row.sku]?.[key]
    return quantity == null ? '확인 필요' : formatQuantity(quantity)
  }

  function changeSort(key: SortKey) {
    setSort((previous) => ({ key, direction: previous?.key === key && previous.direction === 'ascending' ? 'descending' : 'ascending' }))
  }

  function productName(row: ShortMeetingRow, inFullscreen = false) {
    return onProductSelect
      ? <button type="button" data-no-translate title="이 상품의 주문서 원본 보기" onClick={() => { if (!inFullscreen || !onFullscreenTabChange) setExpanded(false); onProductSelect(row, inFullscreen); if (inFullscreen && onFullscreenTabChange) requestAnimationFrame(() => document.getElementById(`${fullscreenId}-original`)?.focus()) }} className="break-words text-left font-medium text-primary underline underline-offset-2 [overflow-wrap:anywhere] hover:opacity-80">{row.productName}</button>
      : <span data-no-translate className="font-medium">{row.productName}</span>
  }

  function changeFullscreenTab(event: KeyboardEvent<HTMLButtonElement>, next: 'products' | 'original') {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    onFullscreenTabChange?.(next)
    document.getElementById(`${fullscreenId}-${next}`)?.focus()
  }

  function sortable(key: SortKey, label: React.ReactNode, align: 'left' | 'right' = 'left') {
    const direction = sort?.key === key ? sort.direction : undefined
    const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
    return <th aria-sort={direction} className={`min-w-0 px-0.5 py-2 font-medium sm:px-1 ${align === 'right' ? 'text-right' : 'text-left'}`}>
      <button type="button" onClick={() => changeSort(key)} title={key === 'chinaShipmentDate' || key === 'chinaOrderDate' ? '여러 날짜가 있으면 가장 최근 날짜로 정렬' : '클릭하여 정렬 방향 변경'} className={`inline-flex w-full min-w-0 items-start gap-0.5 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 ${align === 'right' ? 'justify-end text-right' : 'text-left'}`}>
        <span className="min-w-0 break-words [overflow-wrap:anywhere]">{label}</span><Icon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
      </button>
    </th>
  }

  function productTable(expanded = false) {
    return (
      <table className={expanded ? 'w-full min-w-[1050px] table-fixed border-separate border-spacing-0 text-sm [&_tbody_td]:border-b' : 'w-full table-fixed text-xs'}>
        <colgroup>
          {totalDetails ? <><col className="w-[8%]" /><col className="w-[16%]" /><col className="w-[5%]" /><col className="w-[5%]" /><col className="w-[6%]" /><col className="w-[6%]" /><col className="w-[6%]" /><col className="w-[6%]" /><col className="w-[6%]" /><col className="w-[10%]" /><col className="w-[5%]" /><col className="w-[8%]" /><col className="w-[6%]" /><col className="w-[7%]" /></> : <><col className="w-[8%]" /><col className="w-[17%]" /><col className="w-[6%]" /><col className="w-[6%]" /><col className="w-[7%]" /><col className="w-[7%]" /><col className="w-[7%]" /><col className="w-[10%]" /><col className="w-[6%]" /><col className="w-[10%]" /><col className="w-[8%]" /><col className="w-[8%]" /></>}
        </colgroup>
        <thead className={expanded ? 'sticky top-0 z-10 bg-muted text-muted-foreground shadow-sm' : 'bg-muted/50 text-muted-foreground'}><tr>
          {sortable('sku', '품목코드')}{sortable('productName', '상품명 / 옵션')}{totalDetails && sortable('firstQuantity', '1차', 'right')}{totalDetails && sortable('secondQuantity', '2차', 'right')}{sortable('todayOutbound', '당일 출고수량', 'right')}{sortable('currentStock', '국내 현재고', 'right')}{sortable('stockAfterOutbound', totalDetails ? '예상 출고 후 재고' : '출고 후 재고', 'right')}{sortable('averageDailyOutbound', <>평균 출고수량<br />(월평균)</>, 'right')}{sortable('monthOutbound', '당월 출고수량', 'right')}{sortable('outOfStock', '품절리스트')}{sortable('chinaStock', '중국재고', 'right')}{sortable('chinaShipmentDate', '중국출고날짜')}{sortable('chinaOrderStatus', '발주 상태')}{sortable('chinaOrderDate', '발주날짜')}
        </tr></thead>
        <tbody>
          {filtered.length === 0 ? <tr><td className="px-3 py-12 text-center text-muted-foreground" colSpan={totalDetails ? 14 : 12}>{rows.length ? '검색 조건에 맞는 상품이 없습니다.' : '반영된 주문서에 표시할 상품이 없습니다.'}</td></tr> : filtered.map((row) => (
            <tr className="border-t" key={row.sku}>
              <td data-no-translate className={`break-words px-0.5 py-2 font-mono font-medium [overflow-wrap:anywhere] sm:px-1 ${expanded ? 'text-sm' : 'text-xs'}`}>{row.sku}</td>
              <td className="break-words px-0.5 py-2 [overflow-wrap:anywhere] sm:px-1"><div>{productName(row, expanded)}</div><div data-no-translate className={`${expanded ? 'text-sm' : 'text-xs'} text-muted-foreground`}>{row.optionName}</div></td>
              {totalDetails && <Td>{roundQuantity(row, 'firstQuantity')}</Td>}{totalDetails && <Td>{roundQuantity(row, 'secondQuantity')}</Td>}
              <Td>{incomplete ? '확인 필요' : formatQuantity(row.todayOutbound)}</Td><Td>{totalDetails && row.inventoryKnown === false ? '확인 필요' : formatQuantity(row.currentStock)}</Td><Td className={!incomplete && (!totalDetails || row.inventoryKnown !== false) && row.stockAfterOutbound <= 0 ? 'font-semibold text-red-600' : ''}>{incomplete || (totalDetails && row.inventoryKnown === false) ? '확인 필요' : <>{formatQuantity(row.stockAfterOutbound)}{needsAverageReview(row) && <span className="block text-xs font-medium text-amber-700">평균 확인 필요</span>}</>}</Td><Td>{formatQuantity(row.averageDailyOutbound)}</Td><Td>{formatQuantity(row.monthOutbound)}</Td>
              <td className="whitespace-pre-line break-words px-0.5 py-2 [overflow-wrap:anywhere] sm:px-1">{sheetStatus === 'unavailable' ? <span className="text-amber-700">확인 불가</span> : row.outOfStock ? <span className="font-medium text-red-700">{row.outOfStock}</span> : null}</td>
              <Td>{row.chinaStock == null ? '자료 없음' : formatQuantity(row.chinaStock)}</Td>
              <td className="whitespace-pre-line break-words px-0.5 py-2 [overflow-wrap:anywhere] sm:px-1">{row.chinaShipmentDate || '-'}</td><td className="whitespace-pre-line break-words px-0.5 py-2 [overflow-wrap:anywhere] sm:px-1">{row.chinaOrderStatus || '-'}</td><td className="whitespace-pre-line break-words px-0.5 py-2 [overflow-wrap:anywhere] sm:px-1">{row.chinaOrderDate || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  return (
    <Dialog.Root open={expanded} onOpenChange={setExpanded}>
    <section className="w-full min-w-0 rounded-lg border bg-card">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b px-4 py-3">
        <div>
          <h2 className="text-base font-semibold">{totalDetails ? '당일 합계 상품별 현황' : '기준일 상품별 출고 현황'}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{totalDetails ? '1차와 2차 추가 주문을 품목별로 합산합니다.' : '반영한 주문서 전체를 품목별로 합산합니다.'} 평균 출고수량은 발주 화면과 같은 최근 3개월 월평균 기준입니다.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Dialog.Trigger render={(props) => <button {...props} type="button" className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-sm font-medium hover:bg-muted"><Maximize2 aria-hidden="true" className="size-4" />크게 보기</button>} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={riskOnly && !incomplete} disabled={incomplete} onChange={(event) => setRiskOnly(event.target.checked)} /> 재고 위험만 보기{incomplete ? <span className="text-xs text-muted-foreground">(두 차수 반영 후 가능)</span> : hasUnknownInventory && <span className="text-xs text-muted-foreground">(재고 확인 필요 포함)</span>}</label>
          <label className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm"><Search className="size-4 text-muted-foreground" /><span className="sr-only">상품 검색</span><input className="w-48 bg-transparent outline-none" placeholder="품목코드, 상품명, 옵션 검색" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        </div>
      </div>
      <div className="px-4 py-2 text-xs text-muted-foreground">{filtered.length.toLocaleString('ko-KR')}개 상품 표시 · 품절 여부는 <a className="underline underline-offset-2" href="https://docs.google.com/spreadsheets/d/1j5nkny_EUFZlZxRKGDd_myVsRL2DNyhNosQMgneESBs/edit?gid=30673467#gid=30673467" target="_blank" rel="noreferrer">품절리스트</a> 기준 · <span className="hidden xl:inline">열 제목을 눌러 정렬</span><span className="xl:hidden">정렬 기준을 선택</span> · 여러 날짜는 가장 최근 날짜 기준</div>
      <div className="space-y-3 px-3 pb-3 xl:hidden">
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-xs">정렬 기준
            <select value={sort?.key ?? ''} onChange={(event) => setSort(event.target.value ? { key: event.target.value as SortKey, direction: sort?.direction ?? 'ascending' } : null)} className="min-w-0 rounded-md border bg-background px-2 py-2 text-sm">
              <option value="">기본순</option>
              {sortOptions.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <button type="button" disabled={!sort} onClick={() => setSort((previous) => previous ? { ...previous, direction: previous.direction === 'ascending' ? 'descending' : 'ascending' } : null)} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" aria-label="정렬 방향">{sort?.direction === 'descending' ? '내림차순' : '오름차순'}</button>
        </div>
        {filtered.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{rows.length ? '검색 조건에 맞는 상품이 없습니다.' : '반영된 주문서에 표시할 상품이 없습니다.'}</p> : filtered.map((row) => (
          <article className="min-w-0 rounded-md border p-3" key={row.sku}>
            <div className="break-words text-sm font-semibold [overflow-wrap:anywhere]">{productName(row)}</div>
            <div data-no-translate className="mt-0.5 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.optionName} · {row.sku}</div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
              {totalDetails && <MobileField label="1차 출고수량">{roundQuantity(row, 'firstQuantity')}</MobileField>}
              {totalDetails && <MobileField label="2차 출고수량">{roundQuantity(row, 'secondQuantity')}</MobileField>}
              <MobileField label="당일 출고수량">{incomplete ? '확인 필요' : formatQuantity(row.todayOutbound)}</MobileField>
              <MobileField label="국내 현재고">{totalDetails && row.inventoryKnown === false ? '확인 필요' : formatQuantity(row.currentStock)}</MobileField>
              <MobileField label={totalDetails ? '예상 출고 후 재고' : '출고 후 재고'} className={!incomplete && (!totalDetails || row.inventoryKnown !== false) && row.stockAfterOutbound <= 0 ? 'font-semibold text-red-600' : ''}>{incomplete || (totalDetails && row.inventoryKnown === false) ? '확인 필요' : <>{formatQuantity(row.stockAfterOutbound)}{needsAverageReview(row) && <span className="block text-xs font-medium text-amber-700">평균 확인 필요</span>}</>}</MobileField>
              <MobileField label="평균 출고수량 (월평균)">{formatQuantity(row.averageDailyOutbound)}</MobileField>
              <MobileField label="당월 출고수량">{formatQuantity(row.monthOutbound)}</MobileField>
              <MobileField label="품절리스트">{sheetStatus === 'unavailable' ? <span className="text-amber-700">확인 불가</span> : row.outOfStock ? <span className="font-medium text-red-700">{row.outOfStock}</span> : null}</MobileField>
              <MobileField label="중국재고">{row.chinaStock == null ? '자료 없음' : formatQuantity(row.chinaStock)}</MobileField>
              <MobileField label="중국출고날짜">{row.chinaShipmentDate || '-'}</MobileField>
              <MobileField label="발주 상태">{row.chinaOrderStatus || '-'}</MobileField>
              <MobileField label="발주날짜">{row.chinaOrderDate || '-'}</MobileField>
            </dl>
          </article>
        ))}
      </div>
      <div className="hidden w-full min-w-0 xl:block">
        {productTable()}
      </div>
    </section>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-[100] bg-black/40" />
      <Dialog.Popup finalFocus={returnFocus} className="fixed inset-0 z-[101] flex h-[100dvh] w-screen flex-col bg-background text-foreground shadow-xl focus:outline-none">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div><Dialog.Title className="text-xl font-semibold">{fullscreenTab === 'original' ? '주문서 원본' : '상품별 출고 현황'} · 크게 보기</Dialog.Title><Dialog.Description className="mt-1 text-sm text-muted-foreground">{fullscreenTab === 'original' ? '주문서 열 제목을 눌러 정렬할 수 있습니다.' : `${filtered.length.toLocaleString('ko-KR')}개 상품 · 열 제목을 눌러 정렬할 수 있습니다.`}</Dialog.Description></div>
          <Dialog.Close render={(props) => <button {...props} type="button" className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"><X aria-hidden="true" className="size-4" />닫기</button>} />
        </div>
        {onFullscreenTabChange && <div role="tablist" aria-label="크게 보기 탭" className="flex border-b px-4"><button id={`${fullscreenId}-products`} type="button" role="tab" aria-selected={fullscreenTab !== 'original'} aria-controls={`${fullscreenId}-products-panel`} tabIndex={fullscreenTab !== 'original' ? 0 : -1} onClick={() => onFullscreenTabChange('products')} onKeyDown={(event) => changeFullscreenTab(event, 'original')} className={`border-b-2 px-4 py-2 text-sm ${fullscreenTab !== 'original' ? 'border-primary font-semibold' : 'border-transparent'}`}>상품별 현황</button><button id={`${fullscreenId}-original`} type="button" role="tab" aria-selected={fullscreenTab === 'original'} aria-controls={`${fullscreenId}-original-panel`} tabIndex={fullscreenTab === 'original' ? 0 : -1} onClick={() => onFullscreenTabChange('original')} onKeyDown={(event) => changeFullscreenTab(event, 'products')} className={`border-b-2 px-4 py-2 text-sm ${fullscreenTab === 'original' ? 'border-primary font-semibold' : 'border-transparent'}`}>주문서 원본</button></div>}
        {fullscreenTab !== 'original' ? <div id={`${fullscreenId}-products-panel`} role={onFullscreenTabChange ? 'tabpanel' : undefined} aria-labelledby={onFullscreenTabChange ? `${fullscreenId}-products` : undefined} className="flex min-h-0 flex-1 flex-col"><div className="flex flex-wrap items-center gap-4 border-b px-4 py-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={riskOnly && !incomplete} disabled={incomplete} onChange={(event) => setRiskOnly(event.target.checked)} /> 재고 위험만 보기{incomplete ? <span className="text-xs text-muted-foreground">(두 차수 반영 후 가능)</span> : hasUnknownInventory && <span className="text-xs text-muted-foreground">(재고 확인 필요 포함)</span>}</label>
          <label className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm"><Search className="size-4 text-muted-foreground" /><span className="sr-only">상품 검색</span><input className="w-48 bg-transparent outline-none" placeholder="품목코드, 상품명, 옵션 검색" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">{productTable(true)}</div></div> : <div id={`${fullscreenId}-original-panel`} role="tabpanel" aria-labelledby={`${fullscreenId}-original`} className="flex min-h-0 flex-1 flex-col">{fullscreenOriginal}</div>}
      </Dialog.Popup>
    </Dialog.Portal>
    </Dialog.Root>
  )
}

function Td({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <td className={`break-words px-0.5 py-2 text-right tabular-nums [overflow-wrap:anywhere] sm:px-1 ${className}`}>{children}</td>
}

function MobileField({ label, children, className = '' }: { label: string; children: React.ReactNode; className?: string }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className={`mt-0.5 min-h-5 whitespace-pre-line break-words tabular-nums [overflow-wrap:anywhere] ${className}`}>{children}</dd></div>
}

function formatQuantity(value: number): string {
  const rounded = value < 0 ? -Math.round(-value) : Math.round(value)
  return (rounded === 0 ? 0 : rounded).toLocaleString('ko-KR')
}
