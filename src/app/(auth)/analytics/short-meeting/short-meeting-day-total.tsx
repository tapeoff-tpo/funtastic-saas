'use client'

import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react'

export type ShortMeetingDayTotalData = {
  rows: Array<{ sku: string; productName: string; optionName: string; firstQuantity: number; secondQuantity: number; totalQuantity: number }>
  firstAvailable: boolean
  secondAvailable: boolean
}

type SortKey = 'sku' | 'productName' | 'firstQuantity' | 'secondQuantity' | 'totalQuantity'
const collator = new Intl.Collator('ko-KR', { numeric: true, sensitivity: 'base' })

export function ShortMeetingDayTotal({ data }: { data: ShortMeetingDayTotalData }) {
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; direction: 'ascending' | 'descending' } | null>(null)
  const complete = data.firstAvailable && data.secondAvailable
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase()
    const result = data.rows.filter((row) => !term || [row.sku, row.productName, row.optionName].some((value) => value.toLocaleLowerCase().includes(term)))
    if (!sort) return result
    return result.sort((a, b) => {
      const left = sort.key === 'productName' ? `${a.productName} ${a.optionName}` : a[sort.key]
      const right = sort.key === 'productName' ? `${b.productName} ${b.optionName}` : b[sort.key]
      const result = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right))
      return sort.direction === 'ascending' ? result : -result
    })
  }, [data.rows, search, sort])

  function heading(key: SortKey, label: string, right = false) {
    const direction = sort?.key === key ? sort.direction : undefined
    const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
    return <th scope="col" aria-sort={direction} className={`min-w-0 px-1 py-2 font-medium ${right ? 'text-right' : 'text-left'}`}>
      <button type="button" className={`inline-flex w-full min-w-0 items-start gap-0.5 ${right ? 'justify-end text-right' : 'text-left'}`} onClick={() => setSort((previous) => ({ key, direction: previous?.key === key && previous.direction === 'ascending' ? 'descending' : 'ascending' }))}><span className="min-w-0 [overflow-wrap:anywhere]">{label}</span><Icon className="mt-0.5 size-3 shrink-0" aria-hidden="true" /></button>
    </th>
  }

  return (
    <section className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div><h2 className="font-semibold">당일 합계</h2><p className="mt-1 text-xs text-muted-foreground">1차 주문과 2차 추가 주문을 상품별로 합산합니다.</p></div>
        <label className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm"><Search className="size-4 text-muted-foreground" aria-hidden="true" /><span className="sr-only">당일 합계 검색</span><input className="w-48 bg-transparent outline-none" placeholder="품목코드, 상품명, 옵션 검색" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      </div>
      {!complete && <p role="status" className="border-b bg-amber-50 px-4 py-3 text-sm text-amber-900">{!data.firstAvailable && !data.secondAvailable ? '1차와 2차 주문서가 미반영되어 당일 합계가 미완성입니다.' : `${data.firstAvailable ? '2차' : '1차'} 주문서가 미반영되어 당일 합계가 미완성입니다.`}</p>}
      <div className="w-full min-w-0">
        <table className="w-full table-fixed text-xs sm:text-sm">
          <colgroup><col className="w-[19%]" /><col className="w-[33%]" /><col className="w-[16%]" /><col className="w-[16%]" /><col className="w-[16%]" /></colgroup>
          <thead className="bg-muted/50 text-muted-foreground"><tr>{heading('sku', '품목코드')}{heading('productName', '상품명 / 옵션')}{heading('firstQuantity', '1차', true)}{heading('secondQuantity', '2차 추가', true)}{heading('totalQuantity', '당일 합계', true)}</tr></thead>
          <tbody>{filtered.length === 0 ? <tr><td colSpan={5} className="px-3 py-10 text-center text-muted-foreground">{data.rows.length ? '검색 조건에 맞는 상품이 없습니다.' : '반영된 1차 또는 2차 주문서가 없습니다.'}</td></tr> : filtered.map((row) => <tr className="border-t" key={row.sku}>
            <td data-no-translate className="px-1 py-2 font-mono text-xs [overflow-wrap:anywhere]">{row.sku}</td><td className="px-1 py-2 [overflow-wrap:anywhere]"><div data-no-translate>{row.productName}</div><div data-no-translate className="text-xs text-muted-foreground">{row.optionName}</div></td>
            <td className="px-1 py-2 text-right tabular-nums [overflow-wrap:anywhere]">{data.firstAvailable ? row.firstQuantity.toLocaleString('ko-KR') : '-'}</td><td className="px-1 py-2 text-right tabular-nums [overflow-wrap:anywhere]">{data.secondAvailable ? row.secondQuantity.toLocaleString('ko-KR') : '-'}</td><td className="px-1 py-2 text-right font-medium tabular-nums [overflow-wrap:anywhere]">{complete ? row.totalQuantity.toLocaleString('ko-KR') : '-'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
  )
}
