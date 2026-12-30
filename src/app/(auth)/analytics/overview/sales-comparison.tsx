import type { DashboardSalesRow } from './dashboard-sales'

const money = (value: number) => `${Math.round(value).toLocaleString('ko-KR')}원`

export function SalesComparison({ months, throughDay, rows }: { months: string[]; throughDay: number; rows: DashboardSalesRow[] | null }) {
  return <section aria-label="이전 매출 비교" className="space-y-2"><h2 className="text-base font-semibold">이전 매출 비교</h2><div className="grid gap-3 sm:grid-cols-2">{months.map((month, index) => {
    const data = rows?.filter((row) => row.month === month) ?? []
    const total = data.reduce((sum, row) => sum + Number(row.sales) + Number(row.paidShippingFee), 0)
    const same = data.reduce((sum, row) => sum + Number(row.samePeriodSales) + Number(row.samePeriodShippingFee), 0)
    const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
    const endDay = Math.min(throughDay, daysInMonth)
    return <div key={month} className="rounded-md border bg-card p-4"><h3 className="font-semibold">{index === 0 ? '지난달' : '지지난달'} · {month}</h3><div className="mt-3 grid grid-cols-2 gap-3 text-sm"><div><div className="text-xs text-muted-foreground">총매출</div><div className="mt-1 font-semibold tabular-nums">{rows === null || data.length === 0 ? '-' : money(total)}</div></div><div><div className="text-xs text-muted-foreground">동기간 매출{endDay > 0 ? ` (1~${endDay}일)` : ''}</div><div className="mt-1 font-semibold tabular-nums">{rows === null || data.length === 0 || endDay === 0 ? '-' : money(same)}</div></div></div></div>
  })}</div></section>
}
