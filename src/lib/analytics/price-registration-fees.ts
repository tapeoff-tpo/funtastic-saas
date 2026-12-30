import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { priceAmount } from './price-registration-values'

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

export async function getPriceRegistrationFees(userId: string) {
  const raw = await db.execute<{
    settings: Array<{ marketplaceId: string; salesFeePercent: string | number | null }>
    connections: Array<{ id: string; fee: string | number | null }>
  }>(sql`
    SELECT
      COALESCE(
        (SELECT json_agg(json_build_object(
          'marketplaceId', marketplace_id,
          'salesFeePercent', sales_fee_percent
        )) FROM marketplace_business_settings WHERE user_id = ${userId}::uuid),
        '[]'::json
      ) AS settings,
      COALESCE(
        (SELECT json_agg(json_build_object(
          'id', marketplace_id,
          'fee', metadata->>'salesFeePercent'
        )) FROM marketplace_connections WHERE user_id = ${userId}::uuid),
        '[]'::json
      ) AS connections
  `)
  const row = extractRows<{
    settings: Array<{ marketplaceId: string; salesFeePercent: string | number | null }>
    connections: Array<{ id: string; fee: string | number | null }>
  }>(raw)[0]

  const settings = row?.settings ?? []
  const connections = row?.connections ?? []

  const ratesByMarketplace = new Map<string, Set<number | null>>()
  for (const conn of connections) {
    const rates = ratesByMarketplace.get(conn.id) ?? new Set()
    rates.add(priceAmount(conn.fee))
    ratesByMarketplace.set(conn.id, rates)
  }
  const fees: Record<string, number> = {}
  for (const [id, rates] of ratesByMarketplace) {
    const [rate] = rates
    if (rates.size === 1 && rate !== null && rate <= 100) fees[id] = rate
  }
  for (const setting of settings) {
    const rate = priceAmount(setting.salesFeePercent)
    if (rate !== null && rate <= 100) fees[setting.marketplaceId] = rate
  }
  return fees
}
