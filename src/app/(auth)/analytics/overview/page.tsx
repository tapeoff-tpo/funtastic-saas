import type { Metadata } from 'next'
import Link from 'next/link'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import type { MarketplaceSalesRow } from '@/lib/analytics/sales-dashboard'
import { SalesTable } from './sales-table'
import { loadDashboardSales } from './dashboard-sales'
import { SalesSummary } from './sales-summary'
import { SalesComparison } from './sales-comparison'
import { loadDashboardFeeRates } from './dashboard-fees'

export const metadata: Metadata = { title: '매출 대시보드' }

export default async function AnalyticsOverviewPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser()
  if (!user) return null
  const params = await searchParams
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? '') ? params.month! : today.slice(0, 7)
  const userId = await getWorkspaceUserId(user.id)
  const [year, monthNumber] = month.split('-').map(Number)
  const previousDate = new Date(Date.UTC(year, monthNumber - 2, 1))
  const twoMonthsAgoDate = new Date(Date.UTC(year, monthNumber - 3, 1))
  const nextDate = new Date(Date.UTC(year, monthNumber, 1))
  const previousMonth = previousDate.toISOString().slice(0, 7)
  const twoMonthsAgo = twoMonthsAgoDate.toISOString().slice(0, 7)
  const nextMonth = nextDate.toISOString().slice(0, 7)
  const currentDays = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const previousDays = new Date(Date.UTC(year, monthNumber - 1, 0)).getUTCDate()
  const throughDay = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : month < today.slice(0, 7) ? currentDays : 0
  let source: Awaited<ReturnType<typeof loadDashboardSales>> | null = null
  try { source = await loadDashboardSales(userId, `${twoMonthsAgo}-01`, `${nextMonth}-01`, throughDay) }
  catch (error) { console.error('sales dashboard summary failed:', error instanceof Error ? error.message : 'unknown error') }
  let feeRates = new Map<string, number>()
  try { feeRates = await loadDashboardFeeRates(userId) }
  catch (error) { console.error('sales dashboard fee settings failed:', error instanceof Error ? error.message : 'unknown error') }
  const toRows = (key: string): MarketplaceSalesRow[] => (source ?? []).filter((row) => row.month === key).map((row) => ({
    marketplaceId: row.marketplaceId, marketplaceName: row.marketplaceName,
    sales: Number(row.sales), paidShippingFee: Number(row.paidShippingFee), marketplaceFee: 0, productCost: 0,
    actualShippingFee: 0, shippingMargin: 0, boxCost: 0, finalProfit: 0, profitRate: null, hasProfitData: false,
  })).sort((a, b) => b.sales - a.sales)
  const rows = toRows(month)
  const fees = Object.fromEntries(rows.flatMap((row) => {
    const rate = feeRates.get(row.marketplaceId)
    return rate === undefined ? [] : [[row.marketplaceId, row.sales * rate / 100]]
  })) as Record<string, number>
  const previous = toRows(previousMonth)
  const previousSamePeriod = throughDay > 0 && source ? Object.fromEntries(source.filter((row) => row.month === previousMonth).map((row) => [row.marketplaceId, Number(row.samePeriodSales)])) : undefined
  const totals: MarketplaceSalesRow = { marketplaceId: 'total', marketplaceName: '합계', sales: rows.reduce((sum, row) => sum + row.sales, 0), paidShippingFee: rows.reduce((sum, row) => sum + row.paidShippingFee, 0), marketplaceFee: 0, productCost: 0, actualShippingFee: 0, shippingMargin: 0, boxCost: 0, finalProfit: 0, profitRate: null, hasProfitData: false }

  return <div className="space-y-5 text-center">
    <header className="flex flex-wrap items-end justify-between gap-3"><h1 className="text-xl font-bold">매출 대시보드</h1><form className="flex items-end gap-2"><label className="grid gap-1 text-xs text-muted-foreground">조회 월<input type="month" name="month" defaultValue={month} className="h-9 rounded border bg-background px-2 text-sm text-foreground" /></label><button type="submit" className="h-9 rounded border px-4 text-sm">조회</button></form></header>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-left">
      <p className="text-xs font-medium text-indigo-950">📊 19개 시트 매출보고·손익(부가세 보정·품목별 기여도·12월 마감 분석) 대시보드가 연동되었습니다.</p>
      <Link href="/analytics/sales-report" className="inline-flex h-8 items-center rounded-md bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-700">월별 매출보고 바로가기</Link>
    </div>
    <p className="border-l-2 border-amber-500 px-3 py-2 text-sm text-muted-foreground">출고반영 및 로켓·대량 매출 기준입니다. 예상 매출과 이익은 보고파일 기준 집계 연결 중입니다.</p>
    {source === null && <div role="alert" className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">매출 자료를 불러오지 못했습니다. 잠시 후 다시 조회해 주세요.</div>}
    <SalesSummary sales={source === null ? null : totals.sales} paidShippingFee={source === null ? null : totals.paidShippingFee} />
    <SalesComparison months={[previousMonth, twoMonthsAgo]} throughDay={throughDay} rows={source} />
    {source !== null && <>
      <p className="text-xs text-muted-foreground">상단 비교는 결제배송비 포함, 쇼핑몰별 전달 비교는 상품매출 기준입니다. 수수료는 상품매출에 설정 수수료율을 적용한 예상 금액입니다.</p>
      <SalesTable rows={rows} totals={totals} previousRows={previous} previousSamePeriod={previousSamePeriod} fees={fees} completeMonth={month < today.slice(0, 7) && currentDays >= previousDays} costsUnavailable />
    </>}
  </div>
}
