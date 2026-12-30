'use client'

import { Dialog } from '@base-ui/react/dialog'
import { Maximize2, X } from 'lucide-react'
import type { MarketplaceSalesRow } from '@/lib/analytics/sales-dashboard'

const money = (value: number) => Math.round(value).toLocaleString('ko-KR')

export function SalesTable({ rows, totals, previousRows, completeMonth, previousSamePeriod, costsUnavailable = false }: { rows: MarketplaceSalesRow[]; totals: MarketplaceSalesRow; previousRows: MarketplaceSalesRow[]; completeMonth: boolean; previousSamePeriod?: Record<string, number>; costsUnavailable?: boolean }) {
  const previous = new Map(previousRows.map((row) => [row.marketplaceId, row]))
  function table(fullscreen = false) {
    return <div className={fullscreen ? 'min-h-0 flex-1 overflow-auto' : 'overflow-x-auto border'}><table className="w-full min-w-[1200px] text-center text-sm"><thead className="sticky top-0 bg-muted text-muted-foreground"><tr>{['쇼핑몰','상품 매출','결제배송비','수수료','상품원가','실제배송비','박스비','이익금','이익률','전달 매출','전달 동기간 매출','전달 동기간 대비'].map((name, index) => <th key={name} className={`whitespace-nowrap px-3 py-2 font-medium ${index === 9 ? 'border-l-2' : ''}`}>{name}</th>)}</tr></thead><tbody>{rows.length ? rows.map((row) => <Row key={row.marketplaceId} row={row} previous={previous.get(row.marketplaceId)} samePeriodValue={previousSamePeriod?.[row.marketplaceId]} completeMonth={completeMonth} costsUnavailable={costsUnavailable} />) : <tr><td colSpan={12} className="px-3 py-8 text-muted-foreground">선택한 월의 자료가 없습니다.</td></tr>}{rows.length > 0 && <Row row={totals} total previous={previousRows.length ? previousRows.reduce((sum, row) => ({ ...sum, sales: sum.sales + row.sales }), { ...totals, sales: 0 }) : undefined} samePeriodValue={previousSamePeriod && previousRows.length ? Object.values(previousSamePeriod).reduce((sum, value) => sum + value, 0) : undefined} completeMonth={completeMonth} costsUnavailable={costsUnavailable} />}</tbody></table></div>
  }
  return <section aria-label="쇼핑몰별 매출" className="space-y-2"><div className="flex items-center justify-between gap-2"><h2 className="text-base font-semibold">쇼핑몰별 매출 · 매출 내림차순</h2><Dialog.Root><Dialog.Trigger className="inline-flex h-9 items-center gap-2 rounded border px-3 text-sm"><Maximize2 className="size-4" />크게 보기</Dialog.Trigger><Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" /><Dialog.Popup className="fixed inset-0 z-[60] flex h-[100dvh] w-screen flex-col bg-background"><div className="flex items-center justify-between border-b px-4 py-3"><Dialog.Title className="text-lg font-semibold">쇼핑몰별 매출</Dialog.Title><Dialog.Close className="inline-flex items-center gap-1 rounded border px-3 py-2 text-sm"><X className="size-4" />닫기</Dialog.Close></div>{table(true)}</Dialog.Popup></Dialog.Portal></Dialog.Root></div>{table()}</section>
}

function Row({ row, previous, samePeriodValue, completeMonth, total = false, costsUnavailable = false }: { row: MarketplaceSalesRow; previous?: MarketplaceSalesRow; samePeriodValue?: number; completeMonth: boolean; total?: boolean; costsUnavailable?: boolean }) {
  const samePeriod = samePeriodValue ?? (completeMonth ? previous?.sales : undefined)
  const change = samePeriod && samePeriod !== 0 ? (row.sales - samePeriod) / samePeriod * 100 : null
  const values = [total ? '합계' : row.marketplaceName, money(row.sales), money(row.paidShippingFee), costsUnavailable ? '-' : money(row.marketplaceFee), !costsUnavailable && row.hasProfitData ? money(row.productCost) : '-', costsUnavailable ? '-' : money(row.actualShippingFee), costsUnavailable ? '-' : money(row.boxCost), !costsUnavailable && row.hasProfitData ? money(row.finalProfit) : '-', !costsUnavailable && row.hasProfitData && row.profitRate != null ? `${row.profitRate.toFixed(1)}%` : '-', previous ? money(previous.sales) : '-', samePeriod == null ? '-' : money(samePeriod), change == null ? '-' : `${change > 0 ? '+' : ''}${change.toFixed(1)}%`]
  return <tr className={`border-t ${total ? 'bg-muted/40 font-semibold' : ''}`}>{values.map((value, index) => <td key={index} className={`whitespace-nowrap px-3 py-2 text-center tabular-nums ${index === 9 ? 'border-l-2' : ''}`}>{value}</td>)}</tr>
}
