import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { getOutgoingMetricWindows } from './items'

const LARGE_EPISODE_MINIMUM = 100
const MINIMUM_MONTH_SHARE = 0.5
const MINIMUM_BASELINE_SHARE = 0.4
const COMPARABLE_EPISODE_RATIO = 0.5

type OutboundEpisode = {
  date: string
  kind: 'order' | 'bulk_day'
  quantity: number
  attributableToOneMonth: boolean
}

export type HistoricalBulkCandidate = {
  date: string
  kind: OutboundEpisode['kind']
  excludedQuantity: number
  originalAverage: number
  adjustedAverage: number
  adjustedRecentCompletedMonths: number[]
}

export type HistoricalBulkAdjustment = HistoricalBulkCandidate & { applied: boolean }

export function findHistoricalBulkCandidate(
  episodes: readonly OutboundEpisode[],
  completedMonthQuantities: readonly { month: string; quantity: number }[],
): HistoricalBulkCandidate | null {
  if (completedMonthQuantities.length !== 3) return null
  const total = completedMonthQuantities.reduce((sum, month) => sum + month.quantity, 0)
  const completedMonths = new Map(completedMonthQuantities.map((month) => [month.month, month.quantity]))
  const largest = episodes.reduce<OutboundEpisode | null>((best, episode) => {
    if (!episode.attributableToOneMonth || !completedMonths.has(episode.date.slice(0, 7))) return best
    return !best || episode.quantity > best.quantity ? episode : best
  }, null)
  if (!largest || largest.quantity < LARGE_EPISODE_MINIMUM) return null
  const month = largest.date.slice(0, 7)
  const remaining = total - largest.quantity
  if (
    remaining <= 0
    || largest.quantity > (completedMonths.get(month) ?? 0)
    || largest.quantity < (completedMonths.get(month) ?? 0) * MINIMUM_MONTH_SHARE
    || largest.quantity < total * MINIMUM_BASELINE_SHARE
  ) return null

  const comparableQuantity = Math.max(LARGE_EPISODE_MINIMUM, largest.quantity * COMPARABLE_EPISODE_RATIO)
  if (episodes.some((episode) => episode !== largest && episode.quantity >= comparableQuantity)) return null

  return {
    date: largest.date,
    kind: largest.kind,
    excludedQuantity: largest.quantity,
    originalAverage: Math.round(total * 10 / 3) / 10,
    adjustedAverage: Math.round(remaining * 10 / 3) / 10,
    adjustedRecentCompletedMonths: completedMonthQuantities.slice(-2).map((period) =>
      Math.max(0, period.quantity - (period.month === month ? largest.quantity : 0))),
  }
}

export async function getHistoricalBulkCandidates(
  userId: string,
  now: Date,
): Promise<Map<string, HistoricalBulkCandidate>> {
  const {
    previousThreeMonthDate, twoMonthsAgoDate, previousMonthDate, currentMonthDate, nextMonthDate,
  } = getOutgoingMetricWindows(now)
  const completedMonthStarts = [previousThreeMonthDate, twoMonthsAgoDate, previousMonthDate]
  const result = await db.execute<OutboundEpisode & { sku: string; monthQuantities: Record<string, number> }>(sql`
    WITH lines AS (
      SELECT sku, shipment_date,
        NULLIF(BTRIM(source_order_number), '') AS order_number,
        COALESCE(NULLIF(BTRIM(marketplace_id), ''), BTRIM(COALESCE(marketplace_name, ''))) AS market,
        (COALESCE(marketplace_id, '') IN ('channel-sales:bulk', 'manual-bulk')
          OR BTRIM(COALESCE(marketplace_name, '')) IN ('대량', 'M테이포프(대량)', '테이포프(대량)')) AS marked_bulk,
        CASE WHEN claim_type = 'return' THEN -quantity ELSE quantity END AS net
      FROM outbound_reflection_lines
      WHERE user_id = ${userId}::uuid AND reflection_status = 'applied'
        AND sku IS NOT NULL AND shipment_date >= ${completedMonthStarts[0]}::date
        AND shipment_date < ${nextMonthDate}::date
    ), monthly AS (
      SELECT sku, to_char(shipment_date, 'YYYY-MM') AS month, SUM(net)::int AS quantity
      FROM lines WHERE shipment_date < ${currentMonthDate}::date
      GROUP BY sku, to_char(shipment_date, 'YYYY-MM')
    ), candidate_skus AS (
      SELECT sku, jsonb_object_agg(month, quantity) AS quantities FROM monthly
      GROUP BY sku HAVING MAX(quantity) >= ${LARGE_EPISODE_MINIMUM}
    ), orders AS (
      SELECT lines.sku, market, order_number, marked_bulk,
        MIN(shipment_date) FILTER (WHERE net > 0) AS first_shipment,
        COUNT(DISTINCT date_trunc('month', shipment_date)) = 1 AS same_month,
        SUM(net)::int AS quantity
      FROM lines JOIN candidate_skus ON candidate_skus.sku = lines.sku
      WHERE order_number IS NOT NULL
      GROUP BY lines.sku, market, order_number, marked_bulk
    ), episodes AS (
      SELECT sku, MIN(first_shipment)::text AS date,
        CASE WHEN marked_bulk AND same_month THEN 'bulk_day' ELSE 'order' END AS kind,
        same_month AS "attributableToOneMonth", SUM(quantity)::int AS quantity
      FROM orders WHERE first_shipment IS NOT NULL
      GROUP BY sku, marked_bulk, same_month, CASE
        WHEN marked_bulk AND same_month THEN jsonb_build_array(first_shipment)
        ELSE jsonb_build_array(market, order_number)
      END
      HAVING SUM(quantity) >= ${LARGE_EPISODE_MINIMUM}
    )
    SELECT episodes.*, candidate_skus.quantities AS "monthQuantities"
    FROM episodes JOIN candidate_skus USING (sku)
  `)

  const episodeGroups = new Map<string, (typeof result)[number][]>()
  for (const row of result) {
    const group = episodeGroups.get(row.sku)
    if (group) group.push(row)
    else episodeGroups.set(row.sku, [row])
  }
  const candidates = new Map<string, HistoricalBulkCandidate>()
  for (const [sku, episodes] of episodeGroups) {
    const quantities = episodes[0].monthQuantities
    const months = completedMonthStarts.map((start) => {
      const month = start.slice(0, 7)
      return { month, quantity: quantities[month] ?? 0 }
    })
    const candidate = findHistoricalBulkCandidate(episodes, months)
    if (candidate) candidates.set(sku, candidate)
  }
  return candidates
}
