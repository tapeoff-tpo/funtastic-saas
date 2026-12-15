import 'server-only'
import { z } from 'zod'

const responseSchema = z.object({
  truncated: z.boolean(),
  deposits: z.array(z.object({
    id: z.string().min(1),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    payer: z.string(),
    amount: z.number().int().positive(),
  })).max(500),
})

export async function getB2bDeposits() {
  const token = process.env.SAAS_DEPOSIT_SYNC_TOKEN?.trim()
  if (!token) return { status: 'unconfigured' as const, deposits: [] }

  try {
    const origin = new URL(process.env.B2B_DEPOSIT_ORIGIN || 'https://funtasticb2b.com')
    const isLocal = process.env.NODE_ENV === 'development' && origin.hostname === '127.0.0.1'
    if (origin.protocol !== 'https:' && !isLocal) throw new Error('HTTPS required')
    const response = await fetch(new URL('/api/integrations/saas/deposits', origin), {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error('Deposit source unavailable')
    const data = responseSchema.parse(await response.json())
    const deposits = [...new Map(data.deposits.map((deposit) => [
      'b2b:' + deposit.id, { ...deposit, id: 'b2b:' + deposit.id },
    ])).values()]
    return { status: 'ready' as const, deposits, truncated: data.truncated }
  } catch {
    return { status: 'unavailable' as const, deposits: [] }
  }
}
