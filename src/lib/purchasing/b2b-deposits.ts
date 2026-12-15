import 'server-only'
import { z } from 'zod'
import { isDepositPeriod, type DepositPeriod } from './deposit-period'

const depositSchema = z.object({
  id: z.string().min(1),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
  payer: z.string(),
  amount: z.number().int().positive(),
})
const responseSchema = z.object({
  truncated: z.boolean(),
  nextCursor: z.string().min(1).nullable(),
  deposits: z.array(depositSchema).max(500),
})

export async function getB2bDeposits(period: DepositPeriod) {
  if (!isDepositPeriod(period)) return { status: 'invalid-period' as const, deposits: [] }
  const token = process.env.SAAS_DEPOSIT_SYNC_TOKEN?.trim()
  if (!token) return { status: 'unconfigured' as const, deposits: [] }

  try {
    const origin = new URL(process.env.B2B_DEPOSIT_ORIGIN || 'https://funtasticb2b.com')
    const isLocal = process.env.NODE_ENV === 'development' && origin.hostname === '127.0.0.1'
    if (origin.protocol !== 'https:' && !isLocal) throw new Error('HTTPS required')
    const url = new URL('/api/integrations/saas/deposits', origin)
    url.searchParams.set('from', period.from)
    url.searchParams.set('to', period.to)
    const options = {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store' as const,
      redirect: 'error' as const,
      signal: AbortSignal.timeout(20000),
    }
    const deposits = new Map<string, z.infer<typeof depositSchema>>()
    const cursors = new Set<string>()
    for (;;) {
      const response = await fetch(url, options)
      if (!response.ok) throw new Error('Deposit source unavailable')
      const data = responseSchema.parse(await response.json())
      for (const deposit of data.deposits) {
        const day = deposit.day.slice(0, 10)
        if (day < period.from || day > period.to) throw new Error('Deposit outside requested dates')
        const id = 'b2b:' + deposit.id
        deposits.set(id, { ...deposit, id })
      }
      if (!data.truncated) return { status: 'ready' as const, deposits: [...deposits.values()] }
      if (!data.nextCursor || cursors.has(data.nextCursor)) throw new Error('Incomplete deposit pagination')
      cursors.add(data.nextCursor)
      url.searchParams.set('cursor', data.nextCursor)
    }
  } catch {
    return { status: 'unavailable' as const, deposits: [] }
  }
}
