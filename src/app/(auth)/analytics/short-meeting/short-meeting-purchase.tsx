'use client'

import { useMemo, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Maximize2, Search, X } from 'lucide-react'

export type ShortMeetingPurchaseRow = {
  sku: string
  productName: string
  optionName: string | null
  outgoing: number
  domestic: number | null
  china: number | null
  pipeline: number | null
  target: number | null
  recommended: number | null
  reason: string
  relatedOption: boolean
}

type SortKey = 'sku' | 'productName' | 'outgoing' | 'domestic' | 'china' | 'pipeline' | 'target' | 'recommended' | 'reason'
type Direction = 'ascending' | 'descending'
const columns: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: 'sku', label: '품목코드' }, { key: 'productName', label: '상품명 / 옵션' },
  { key: 'outgoing', label: '당일 출고수량', numeric: true }, { key: 'domestic', label: '예상 국내재고', numeric: true },
  { key: 'china', label: '중국재고', numeric: true }, { key: 'pipeline', label: '진행 발주', numeric: true },
  { key: 'target', label: '목표 재고', numeric: true }, { key: 'recommended', label: '추천 발주수량', numeric: true },
  { key: 'reason', label: '추천 근거' },
]
const collator = new Intl.Collator('ko-KR', { numeric: true, sensitivity: 'base' })
const firstRoundNotice = '2차 주문서가 반영되지 않아 1차 출고분만 반영한 예상값입니다. 2차 주문을 업로드하면 추천 수량이 달라질 수 있습니다.'

export function ShortMeetingPurchase({ rows, meetingDate, firstRoundOnly = false }: { rows: ShortMeetingPurchaseRow[]; meetingDate: string; firstRoundOnly?: boolean }) {
  const [search, setSearch] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; direction: Direction } | null>(null)
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase()
    const result = rows.filter((row) => !term || [row.sku, row.productName, row.optionName ?? ''].some((value) => value.toLocaleLowerCase().includes(term)))
    if (!sort) return result
    const value = (row: ShortMeetingPurchaseRow) => sort.key === 'productName' ? `${row.productName} ${row.optionName ?? ''}` : row[sort.key]
    return result.sort((a, b) => {
      const left = value(a), right = value(b)
      if (left == null) return right == null ? 0 : 1
      if (right == null) return -1
      const comparison = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right))
      return sort.direction === 'ascending' ? comparison : -comparison
    })
  }, [rows, search, sort])

  function changeSort(key: SortKey) {
    setSort((previous) => ({ key, direction: previous?.key === key && previous.direction === 'ascending' ? 'descending' : 'ascending' }))
  }
  async function downloadExcel() {
    setExportError(false)
    setExporting(true)
    try {
      const { downloadShortMeetingPurchaseWorkbook } = await import('./short-meeting-purchase-export')
      if (firstRoundOnly) downloadShortMeetingPurchaseWorkbook(filtered, meetingDate, true)
      else downloadShortMeetingPurchaseWorkbook(filtered, meetingDate)
    } catch {
      setExportError(true)
    } finally {
      setExporting(false)
    }
  }
  const downloadButton = <button type="button" onClick={downloadExcel} disabled={exporting} className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"><Download aria-hidden="true" className="size-4" />{exporting ? '엑셀 준비 중' : '엑셀 다운로드'}</button>
  const searchBox = <label className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm"><Search className="size-4 text-muted-foreground" /><span className="sr-only">상품 검색</span><input className="w-48 bg-transparent outline-none" placeholder="품목코드, 상품명, 옵션 검색" value={search} onChange={(event) => setSearch(event.target.value)} /></label>

  function table(expanded = false) {
    return <table className={expanded ? 'w-full min-w-[900px] table-fixed border-separate border-spacing-0 text-sm [&_tbody_td]:border-b' : 'w-full table-fixed text-xs'}>
      <colgroup><col className="w-[9%]" /><col className="w-[18%]" /><col className="w-[8%]" /><col className="w-[9%]" /><col className="w-[8%]" /><col className="w-[8%]" /><col className="w-[8%]" /><col className="w-[9%]" /><col className="w-[23%]" /></colgroup>
      <thead className={expanded ? 'sticky top-0 z-10 bg-muted text-muted-foreground shadow-sm' : 'bg-muted/50 text-muted-foreground'}><tr>{columns.map(({ key, label, numeric }) => {
        const direction = sort?.key === key ? sort.direction : undefined
        const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
        return <th key={key} aria-sort={direction} className={`px-1 py-2 font-medium ${numeric ? 'text-right' : 'text-left'}`}><button type="button" onClick={() => changeSort(key)} className={`inline-flex w-full min-w-0 items-start gap-0.5 hover:text-foreground ${numeric ? 'justify-end text-right' : 'text-left'}`}><span className="min-w-0 break-words [overflow-wrap:anywhere]">{label}</span><Icon aria-hidden="true" className="mt-0.5 size-3 shrink-0" /></button></th>
      })}</tr></thead>
      <tbody>{filtered.length === 0 ? <tr><td colSpan={columns.length} className="py-8 text-center text-muted-foreground">{rows.length ? '검색 조건에 맞는 상품이 없습니다.' : '발주가 필요한 상품이 없습니다.'}</td></tr> : filtered.map((row) => <tr key={row.sku}>
        <td data-no-translate className="break-all px-1 py-2">{row.sku}</td><td data-no-translate className="break-words px-1 py-2 [overflow-wrap:anywhere]"><div>{row.productName}</div><div className="text-muted-foreground">{row.optionName}</div>{row.relatedOption && <span className="text-xs text-blue-700">연관 옵션</span>}</td>
        {[row.outgoing, row.domestic, row.china, row.pipeline, row.target, row.recommended].map((number, index) => <td key={index} className={`break-words px-1 py-2 text-right tabular-nums [overflow-wrap:anywhere] ${index === 5 ? 'font-semibold' : ''}`}>{formatQuantity(number)}</td>)}<td className="break-words px-1 py-2 [overflow-wrap:anywhere]">{row.reason}</td>
      </tr>)}</tbody>
    </table>
  }

  return <Dialog.Root><section className="overflow-hidden rounded-lg border bg-card">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4"><div><h2 className="text-base font-semibold">발주 필요 상품</h2><p className="text-sm text-muted-foreground">발주 추천과 재고 확인이 필요한 상품 및 함께 발주할 연관 옵션을 표시합니다.</p></div><div className="flex flex-wrap items-center gap-3">{downloadButton}<Dialog.Trigger render={(props) => <button {...props} type="button" className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-sm hover:bg-muted"><Maximize2 aria-hidden="true" className="size-4" />크게 보기</button>} />{searchBox}</div></div>
    {firstRoundOnly && <p role="status" className="mx-4 mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{firstRoundNotice}</p>}
    <p className="px-4 py-2 text-xs text-muted-foreground">{filtered.length.toLocaleString('ko-KR')}개 상품 표시 · 열 제목을 눌러 정렬 · 엑셀에는 현재 검색·정렬된 목록이 담깁니다.</p>
    {exportError && <p role="alert" className="mx-4 mb-2 text-sm text-red-700">엑셀 파일을 만들지 못했습니다. 다시 시도해 주세요.</p>}
    <div className="px-3 pb-3 xl:hidden"><div className="mb-3 flex gap-2"><label className="grid flex-1 gap-1 text-xs">정렬 기준<select value={sort?.key ?? ''} onChange={(event) => setSort(event.target.value ? { key: event.target.value as SortKey, direction: sort?.direction ?? 'ascending' } : null)} className="rounded-md border bg-background px-2 py-2 text-sm"><option value="">기본순</option>{columns.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}</select></label><button type="button" disabled={!sort} onClick={() => setSort((previous) => previous ? { ...previous, direction: previous.direction === 'ascending' ? 'descending' : 'ascending' } : null)} className="self-end rounded-md border px-3 py-2 text-sm disabled:opacity-50" aria-label="정렬 방향">{sort?.direction === 'descending' ? '내림차순' : '오름차순'}</button></div>
      {filtered.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{rows.length ? '검색 조건에 맞는 상품이 없습니다.' : '발주가 필요한 상품이 없습니다.'}</p> : <div className="space-y-3">{filtered.map((row) => <article key={row.sku} className="rounded-md border p-3"><div data-no-translate className="break-words text-sm font-semibold">{row.productName}</div><div data-no-translate className="break-words text-xs text-muted-foreground">{row.optionName} · {row.sku}{row.relatedOption && ' · 연관 옵션'}</div><dl className="mt-3 grid grid-cols-2 gap-2 text-sm">{columns.slice(2).map(({ key, label }) => <div key={key}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words tabular-nums">{key === 'reason' ? row.reason : formatQuantity(row[key] as number | null)}</dd></div>)}</dl></article>)}</div>}
    </div><div className="hidden xl:block">{table()}</div>
  </section><Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-[100] bg-black/40" /><Dialog.Popup className="fixed inset-0 z-[101] flex h-[100dvh] w-screen flex-col bg-background text-foreground shadow-xl focus:outline-none"><div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"><div><Dialog.Title className="text-xl font-semibold">발주 필요 상품 · 크게 보기</Dialog.Title><Dialog.Description className="mt-1 text-sm text-muted-foreground">열 제목을 눌러 정렬할 수 있으며, 엑셀에는 현재 검색·정렬된 목록이 담깁니다.</Dialog.Description></div><div className="flex items-center gap-2">{downloadButton}<Dialog.Close render={(props) => <button {...props} type="button" className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm hover:bg-muted"><X aria-hidden="true" className="size-4" />닫기</button>} /></div></div>{firstRoundOnly && <p role="status" className="border-b bg-amber-50 px-4 py-3 text-sm text-amber-900">{firstRoundNotice}</p>}{exportError && <p role="alert" className="px-4 pt-2 text-sm text-red-700">엑셀 파일을 만들지 못했습니다. 다시 시도해 주세요.</p>}<div className="border-b px-4 py-3">{searchBox}</div><div className="min-h-0 flex-1 overflow-auto">{table(true)}</div></Dialog.Popup></Dialog.Portal></Dialog.Root>
}

function formatQuantity(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '확인 필요'
  const rounded = value < 0 ? -Math.round(-value) : Math.round(value)
  return (rounded === 0 ? 0 : rounded).toLocaleString('ko-KR')
}
