import { lockExistingShipmentForDocument } from './shipment-document-lifecycle'
import { sql } from 'drizzle-orm'
import { getCommonPrice, priceAmount } from '@/lib/analytics/price-registration-values'
import { db } from '@/lib/db'
import type { calculateShipmentCost } from './shipment-cost'

type ShipmentCostInputs = Parameters<typeof calculateShipmentCost>[1] & { billedCbm?: number | null }

export async function confirmShipmentCost(entry: {
  userId: string
  shipmentId: string
  actorId: string
  bl: string
  date: string
  snapshot: string
  expectedConfirmedAt?: string
  inputs: ShipmentCostInputs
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
    if (entry.expectedConfirmedAt) {
      const updated = await tx.execute(sql`
        UPDATE shipment_landed_costs
        SET actor_id = ${entry.actorId}, bl = ${entry.bl}, cost_date = ${entry.date},
          snapshot = ${entry.snapshot}, inputs = ${JSON.stringify(entry.inputs)}::jsonb,
          result = ${JSON.stringify(entry.result)}::jsonb, confirmed_at = clock_timestamp()
        WHERE user_id = ${entry.userId} AND shipment_id = ${entry.shipmentId}
          AND confirmed_at::text = ${entry.expectedConfirmedAt}
        RETURNING shipment_id
      `)
      return updated.length > 0
    }
    const inserted = await tx.execute(sql`
      INSERT INTO shipment_landed_costs (user_id, shipment_id, actor_id, bl, cost_date, snapshot, inputs, result)
      VALUES (${entry.userId}, ${entry.shipmentId}, ${entry.actorId}, ${entry.bl}, ${entry.date},
        ${entry.snapshot}, ${JSON.stringify(entry.inputs)}::jsonb, ${JSON.stringify(entry.result)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING shipment_id
    `)
    return inserted.length > 0
  })
}

export type ShipmentCostEdit = {
  bl: string
  date: string
  confirmedAt: string
  inputs: ShipmentCostInputs
}

type ConfirmedShipmentCost = ShipmentCostEdit & {
  result: Omit<ReturnType<typeof calculateShipmentCost>, 'allocations'> & Partial<Pick<ReturnType<typeof calculateShipmentCost>, 'allocations'>>
  purchasePricesCny: Record<string, number>
}

async function hasShipmentCostsTable() {
  const [state] = await db.execute<{ exists: boolean }>(sql`SELECT to_regclass('shipment_landed_costs') IS NOT NULL AS exists`)
  return Boolean(state?.exists)
}

export async function listConfirmedShipmentCostIds(userId: string) {
  if (!await hasShipmentCostsTable()) return []
  const rows = await db.execute<{ shipmentId: string }>(sql`
    SELECT shipment_id AS "shipmentId" FROM shipment_landed_costs WHERE user_id = ${userId}
  `)
  return rows.map(({ shipmentId }) => shipmentId)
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

type ShipmentSellingPrice = { b2b: number | null; b2c: number | null; registration: Record<string, unknown> | null }

export async function listShipmentCostSellingPrices(userId: string, skus: string[]): Promise<Map<string, ShipmentSellingPrice>> {
  if (!skus.length) return new Map()
  const skuList = sql.join(skus.map((sku) => sql`${sku}`), sql`, `)
  const rows = await db.execute<{ sku: string; raw: Record<string, unknown> | null; b2b: string | number | null; b2c: string | number | null }>(sql`
    WITH registered AS (
      SELECT DISTINCT ON (product_code) product_code AS sku, raw_data AS raw
      FROM analytics_price_table_rows
      WHERE user_id = ${userId} AND product_code IN (${skuList}) AND source_sheet_name = '상품등록'
      ORDER BY product_code, updated_at DESC, id DESC
    ), workflow AS (
      SELECT DISTINCT ON (sabangnet_code) sabangnet_code AS sku, b2b_price AS b2b, b2c_price AS b2c
      FROM new_product_workflow_items
      WHERE user_id = ${userId} AND sabangnet_code IN (${skuList})
      ORDER BY sabangnet_code, created_at DESC, id DESC
    )
    SELECT sku, raw, b2b, b2c FROM registered FULL JOIN workflow USING (sku)
  `)
  return new Map(rows.map(({ sku, raw, b2b, b2c }) => {
    const common = getCommonPrice(raw ?? {})
    const resolve = (workflow: string | number | null, field: string) =>
      [priceAmount(workflow), priceAmount(raw?.[field]), common].find((value) => value != null && value > 0) ?? null
    return [sku, { b2b: resolve(b2b, 'B2B 판매가'), b2c: resolve(b2c, 'B2C 판매가'), registration: raw === null ? null : { ...raw, __productB2BPrice: b2b, __productB2CPrice: b2c } }]
  }))
}
