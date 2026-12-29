import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { analyticsMonthKey, getCachedSalesDashboardData } from '@/lib/analytics/sales-dashboard'
import { SalesTable } from './sales-table'

export const metadata: Metadata = { title: '매출 대시보드' }
const money = (value: number) => `${Math.round(value).toLocaleString('ko-KR')}원`
const rate = (value: number | null) => value == null ? '-' : `${value.toFixed(1)}%`

export default async function AnalyticsOverviewPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser()
  if (!user) return null
  const params = await searchParams
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? '') ? params.month! : analyticsMonthKey()
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const [year, monthNumber] = month.split('-').map(Number)
  const previousMonthDate = new Date(Date.UTC(year, monthNumber - 2, 1))
  const previousMonth = `${previousMonthDate.getUTCFullYear()}-${String(previousMonthDate.getUTCMonth() + 1).padStart(2, '0')}`
  const currentMonthDays = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const previousMonthDays = new Date(Date.UTC(year, monthNumber - 1, 0)).getUTCDate()
  const [data, previous] = await Promise.all([getCachedSalesDashboardData(workspaceUserId, month), getCachedSalesDashboardData(workspaceUserId, previousMonth)])
  const rows = [...data.rows].sort((a, b) => b.sales - a.sales)
  return <div className="space-y-5 text-center">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-xl font-bold">매출 대시보드</h1>
      <form className="flex items-end gap-2"><label className="grid gap-1 text-xs text-muted-foreground">조회 월<input type="month" name="month" defaultValue={month} className="h-9 rounded border bg-background px-2 text-sm text-foreground" /></label><button type="submit" className="h-9 rounded border px-4 text-sm">조회</button></form>
    </header>
    <p className="border-l-2 border-amber-500 px-3 py-2 text-sm text-muted-foreground">기존 매출분석 집계 기준입니다. 보고파일과의 부가세·쿠팡배송비 대조가 완료되기 전에는 이익금과 예상금액을 잠정 수치로 확인해 주세요.</p>
    <section aria-label="매출 요약" className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{data.cards.map((card) => <div key={card.key} className="rounded-md border bg-card p-4"><div className="text-xs text-muted-foreground">{card.label}</div><div className="mt-2 text-xl font-semibold tabular-nums">{card.suffix === '%' ? `${card.value.toFixed(1)}%` : money(card.value)}</div><div className="mt-1 text-xs text-muted-foreground">{card.subLabel}</div></div>)}</div>
      <div className="overflow-x-auto border"><table className="w-full min-w-[620px] text-center text-sm"><thead className="bg-muted/40 text-muted-foreground"><tr><th className="px-3 py-2">이전 월</th><th className="px-3 py-2">매출 총액</th><th className="px-3 py-2">동기간 매출</th><th className="px-3 py-2">선택 월 대비</th></tr></thead><tbody>{data.comparison.rows.map((row) => <tr key={row.monthLabel} className="border-t"><td className="px-3 py-2">{row.monthLabel}</td><Cell>{money(row.totalSales)}</Cell><Cell>{money(row.samePeriodSales)}</Cell><Cell>{rate(row.changeRate)}</Cell></tr>)}</tbody></table></div>
    </section>
    <SalesTable rows={rows} totals={data.totals} previousRows={previous.rows} completeMonth={month < analyticsMonthKey() && currentMonthDays >= previousMonthDays} />
  </div>
}

function Cell({ children }: { children: React.ReactNode }) { return <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums">{children}</td> }
