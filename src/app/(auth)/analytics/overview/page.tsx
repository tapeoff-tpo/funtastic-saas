import { redirect } from 'next/navigation'

export default async function AnalyticsOverviewRedirectPage({
  searchParams,
}: {
  searchParams?: Promise<{ month?: string }>
}) {
  const params = await searchParams
  const month = params?.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month) ? params.month : null
  redirect(month ? `/analytics/sales-report?month=${month}` : '/analytics/sales-report')
}
