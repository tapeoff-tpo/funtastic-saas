import { redirect } from 'next/navigation'

export default async function AnalyticsDeadStockRedirectPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = searchParams ? await searchParams : undefined
  const qs = new URLSearchParams()
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === 'string') qs.set(key, value)
      else if (Array.isArray(value)) {
        for (const item of value) qs.append(key, item)
      }
    }
  }
  const suffix = qs.toString()
  redirect(suffix ? `/inventory/dead-stock?${suffix}` : '/inventory/dead-stock')
}
