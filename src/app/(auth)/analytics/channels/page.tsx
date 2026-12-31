import { redirect } from 'next/navigation'

export default async function ChannelAnalyticsRedirectPage({
  searchParams,
}: {
  searchParams?: Promise<{ month?: string; tab?: string }>
}) {
  const params = await searchParams
  const qs = new URLSearchParams()
  if (params?.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month)) {
    qs.set('period', params.month)
  }
  if (params?.tab === 'new' || params?.tab === 'dead' || params?.tab === 'best') {
    qs.set('tab', params.tab)
  }
  redirect(qs.size > 0 ? `/analytics?${qs.toString()}` : '/analytics')
}
