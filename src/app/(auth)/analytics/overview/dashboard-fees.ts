import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { marketplaceConnections } from '@/lib/db/schema'
import { listMarketplaceBusinessSettings } from '@/lib/marketplace/business-settings'

type ConnectionFee = { marketplaceId: string; metadata: Record<string, unknown> | null }
type CommonFee = { marketplaceId: string; salesFeePercent: string }

function parseRate(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (String(value).trim() === '') return null
  const rate = Number(value)
  return Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : null
}

export function resolveDashboardFeeRates(connections: ConnectionFee[], common: CommonFee[]): Map<string, number> {
  const grouped = new Map<string, Array<number | null>>()
  for (const connection of connections) {
    const rates = grouped.get(connection.marketplaceId) ?? []
    rates.push(parseRate(connection.metadata?.salesFeePercent))
    grouped.set(connection.marketplaceId, rates)
  }
  const result = new Map<string, number>()
  for (const [id, rates] of grouped) {
    if (rates[0] !== null && rates.every((rate) => rate === rates[0])) result.set(id, rates[0]!)
  }
  for (const setting of common) {
    const rate = parseRate(setting.salesFeePercent)
    if (!grouped.has(setting.marketplaceId) && rate !== null) result.set(setting.marketplaceId, rate)
  }
  return result
}

export async function loadDashboardFeeRates(userId: string): Promise<Map<string, number>> {
  const [connections, common] = await Promise.all([
    db.select({ marketplaceId: marketplaceConnections.marketplaceId, metadata: marketplaceConnections.metadata })
      .from(marketplaceConnections).where(eq(marketplaceConnections.userId, userId)),
    listMarketplaceBusinessSettings(userId),
  ])
  return resolveDashboardFeeRates(connections, common)
}
