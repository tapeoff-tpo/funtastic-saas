import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

/** Read active China inventory without running the outbound schema bootstrap. */
export async function getShortMeetingChinaInventory(userId: string) {
  const result = await db.execute<{ sku: string; availableQuantity: number }>(sql`
    SELECT sku, available_quantity AS "availableQuantity"
    FROM saas_china_inventory
    WHERE user_id = ${userId}::uuid AND archived_at IS NULL
  `)
  return Array.isArray(result) ? result : (result as { rows?: Array<{ sku: string; availableQuantity: number }> }).rows ?? []
}
