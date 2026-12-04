import { lockExistingShipmentForDocument } from './shipment-document-lifecycle'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import type { calculateShipmentCost } from './shipment-cost'

export async function confirmShipmentCost(entry: {
  userId: string
  shipmentId: string
  actorId: string
  bl: string
  date: string
  snapshot: string
  inputs: Parameters<typeof calculateShipmentCost>[1]
  result: ReturnType<typeof calculateShipmentCost>
}) {
  return db.transaction(async (tx) => {
    await lockExistingShipmentForDocument(tx, entry)
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('shipment_landed_costs'))`)
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS shipment_landed_costs (
        user_id uuid NOT NULL, shipment_id uuid NOT NULL, actor_id uuid NOT NULL,
        bl text NOT NULL, cost_date date NOT NULL, snapshot text NOT NULL,
        inputs jsonb NOT NULL, result jsonb NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, shipment_id)
      )
    `)
    const inserted = await tx.execute(sql`
      INSERT INTO shipment_landed_costs (user_id, shipment_id, actor_id, bl, cost_date, snapshot, inputs, result)
      VALUES (${entry.userId}, ${entry.shipmentId}, ${entry.actorId}, ${entry.bl}, ${entry.date},
        ${entry.snapshot}, ${JSON.stringify(entry.inputs)}::jsonb, ${JSON.stringify(entry.result)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING shipment_id
    `)
    return inserted.length > 0
  })
}

type ConfirmedShipmentCost = {
  bl: string
  date: string
  confirmedAt: string
  inputs: Parameters<typeof calculateShipmentCost>[1]
  result: ReturnType<typeof calculateShipmentCost>
  purchasePricesCny: Record<string, number>
}

async function hasShipmentCostsTable() {
  const [state] = await db.execute<{ exists: boolean }>(sql`SELECT to_regclass('shipment_landed_costs') IS NOT NULL AS exists`)
  return Boolean(state?.exists)
}

export async function getConfirmedShipmentCost(userId: string, shipmentId: string) {
  if (!await hasShipmentCostsTable()) return null
  const [entry] = await db.execute<ConfirmedShipmentCost>(sql`
    SELECT bl, cost_date::text AS date, confirmed_at::text AS "confirmedAt", inputs, result,
      COALESCE((
        SELECT jsonb_object_agg(sku, unit_price)
        FROM (
          SELECT BTRIM(i.sku) AS sku,
            SUM((c.inputs->'prices'->>i.id::text)::numeric * i.reserved_quantity) / SUM(i.reserved_quantity) AS unit_price
          FROM china_outbound_shipment_items i
          WHERE i.user_id = c.user_id AND i.shipment_id = c.shipment_id
          GROUP BY BTRIM(i.sku)
          HAVING BOOL_AND(jsonb_typeof(c.inputs->'prices'->i.id::text) IS NOT DISTINCT FROM 'number')
        ) priced_items
      ), '{}'::jsonb) AS "purchasePricesCny"
    FROM shipment_landed_costs c
    WHERE user_id = ${userId} AND shipment_id = ${shipmentId}
  `)
  return entry ?? null
}

export type ShipmentCostHistoryRow = { sku: string; bl: string; date: string; quantity: number; unitCost: number; goods?: number | null; allocated?: number | null; cbm?: number | null; exchangeRate?: number | null }

export async function listShipmentCostHistory(userId: string, skus: string[], excludeShipmentId?: string, before?: Pick<ConfirmedShipmentCost, 'date' | 'confirmedAt'>) {
  if (!skus.length || !await hasShipmentCostsTable()) return []
  return db.execute<ShipmentCostHistoryRow>(sql`
    SELECT item->>'sku' AS sku, bl, cost_date::text AS date,
      (item->>'quantity')::integer AS quantity, (item->>'unitCost')::numeric::float8 AS "unitCost",
      (item->>'goods')::float8 AS goods, (item->>'allocated')::float8 AS allocated,
      (item->>'cbm')::float8 AS cbm, (inputs->>'exchangeRate')::float8 AS "exchangeRate"
    FROM shipment_landed_costs CROSS JOIN LATERAL jsonb_array_elements(result->'rows') AS items(item)
    WHERE user_id = ${userId} AND item->>'sku' IN (${sql.join(skus.map((sku) => sql`${sku}`), sql`, `)})
    ${excludeShipmentId ? sql`AND shipment_id <> ${excludeShipmentId}` : sql``}
    ${before ? sql`AND (cost_date, confirmed_at) < (${before.date}::date, ${before.confirmedAt}::timestamptz)` : sql``}
    ORDER BY cost_date DESC, confirmed_at DESC, shipment_id DESC
  `)
}
