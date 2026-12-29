import { and, eq, sql } from 'drizzle-orm'
import type { db } from '@/lib/db'
import { orders } from '@/lib/db/schema'

type CollectionTransaction = Pick<typeof db, 'execute' | 'select'>

/** Serialize all collection paths on the partial unique index identity, including split rows. */
export async function lockAndFindMarketplaceOrder(
  tx: CollectionTransaction,
  marketplaceId: string,
  marketplaceOrderId: string,
) {
  const key = ['orders', marketplaceId, marketplaceOrderId].join(':')
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)`)
  return tx.select({ id: orders.id, userId: orders.userId, isCopy: orders.isCopy })
    .from(orders)
    .where(and(eq(orders.marketplaceId, marketplaceId), eq(orders.marketplaceOrderId, marketplaceOrderId)))
}
