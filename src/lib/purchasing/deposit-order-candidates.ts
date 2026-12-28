import { z } from 'zod'

export const depositOrderCandidatesSchema = z.object({
  truncated: z.boolean(),
  orders: z.array(z.object({
    orderNo: z.string().min(1),
    orderedAt: z.string().datetime(),
    amount: z.number().int().nonnegative(),
    orderer: z.string(),
    company: z.string(),
    businessNo: z.string(),
    pin: z.string(),
    linked: z.boolean(),
    items: z.array(z.object({ productName: z.string(), quantity: z.number().int().positive() })).max(5),
    moreItems: z.boolean(),
  })).max(10),
})

export type DepositOrder = z.infer<typeof depositOrderCandidatesSchema>['orders'][number]
export type DepositOrderLookup =
  | ({ status: 'ready' } & z.infer<typeof depositOrderCandidatesSchema>)
  | { status: 'unavailable' }
