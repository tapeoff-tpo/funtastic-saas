import { redirect } from 'next/navigation'

export default async function CsClaimsRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    const str = Array.isArray(value) ? value[0] : value
    if (str) sp.set(key, str)
  }
  const qs = sp.toString()
  redirect(`/orders/claims${qs ? `?${qs}` : ''}`)
}
