import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

export type DashboardSalesRow = { month: string; marketplaceId: string; marketplaceName: string; sales: number; paidShippingFee: number; samePeriodSales: number; samePeriodShippingFee: number }

/** Read monthly sales without joining every shipment to cost and packaging tables. */
export async function loadDashboardSales(userId: string, start: string, end: string, throughDay = 31): Promise<DashboardSalesRow[]> {
  const cutoffDay = Number.isInteger(throughDay) ? Math.max(0, Math.min(31, throughDay)) : 0
  const result = await db.execute<DashboardSalesRow>(sql`
    WITH order_lines AS (
      SELECT to_char(l.shipment_date, 'YYYY-MM') AS month,
        CASE WHEN regexp_replace(COALESCE(l.marketplace_name, ''), '[[:space:]]+', '', 'g') LIKE '%로켓배송%' OR l.marketplace_id = 'coupang-rocket' THEN 'coupang-rocket'
          WHEN regexp_replace(COALESCE(l.marketplace_name, ''), '[[:space:]]+', '', 'g') LIKE '%대량%' THEN 'channel-sales:bulk'
          ELSE COALESCE(NULLIF(l.marketplace_id, ''), 'sabangnet-other') END AS marketplace_id,
        MAX(COALESCE(NULLIF(l.marketplace_name, ''), l.marketplace_id, '미분류')) AS marketplace_name,
        COALESCE(l.source_order_number, l.source_key) AS source_order_number,
        SUM(CASE WHEN l.claim_type = 'return' THEN -l.sales_amount ELSE l.sales_amount END) AS sales,
        CASE WHEN l.claim_type = 'return' THEN -MAX(COALESCE(l.shipping_fee, 0)) ELSE MAX(COALESCE(l.shipping_fee, 0)) END AS paid_shipping,
        COALESCE(SUM(CASE WHEN l.claim_type = 'return' THEN -l.sales_amount ELSE l.sales_amount END) FILTER (WHERE EXTRACT(DAY FROM l.shipment_date) <= ${cutoffDay}), 0) AS same_sales,
        CASE WHEN l.claim_type = 'return' THEN -COALESCE(MAX(l.shipping_fee) FILTER (WHERE EXTRACT(DAY FROM l.shipment_date) <= ${cutoffDay}), 0)
          ELSE COALESCE(MAX(l.shipping_fee) FILTER (WHERE EXTRACT(DAY FROM l.shipment_date) <= ${cutoffDay}), 0) END AS same_shipping
      FROM outbound_reflection_lines l
      WHERE l.user_id = ${userId}::uuid AND l.reflection_status = 'applied'
        AND l.shipment_date >= ${start}::date AND l.shipment_date < ${end}::date
        AND COALESCE(l.claim_type, '') <> 'cancel'
        AND regexp_replace(COALESCE(l.marketplace_name, ''), '[[:space:]]+', '', 'g') NOT LIKE '%로켓배송%'
        AND regexp_replace(COALESCE(l.marketplace_name, ''), '[[:space:]]+', '', 'g') NOT LIKE '%대량%'
        AND COALESCE(l.marketplace_id, '') <> 'coupang-rocket'
      GROUP BY 1, 2, COALESCE(l.source_order_number, l.source_key), l.claim_type
    ), totals AS (
      SELECT month, marketplace_id, MAX(marketplace_name) AS marketplace_name, SUM(sales) AS sales, SUM(paid_shipping) AS paid_shipping, SUM(same_sales) AS same_sales, SUM(same_shipping) AS same_shipping FROM order_lines GROUP BY 1, 2
      UNION ALL
      SELECT to_char(occurred_on, 'YYYY-MM'), CASE WHEN channel = 'rocket' THEN 'coupang-rocket' ELSE 'channel-sales:bulk' END,
        CASE WHEN channel = 'rocket' THEN '로켓배송' ELSE '대량' END, SUM(sales_amount), SUM(COALESCE(paid_shipping_fee, 0)),
        COALESCE(SUM(sales_amount) FILTER (WHERE EXTRACT(DAY FROM occurred_on) <= ${cutoffDay}), 0),
        COALESCE(SUM(COALESCE(paid_shipping_fee, 0)) FILTER (WHERE EXTRACT(DAY FROM occurred_on) <= ${cutoffDay}), 0)
      FROM channel_sales_lines WHERE user_id = ${userId}::uuid AND occurred_on >= ${start}::date AND occurred_on < ${end}::date GROUP BY 1, 2, 3
    )
    SELECT month, marketplace_id AS "marketplaceId", MAX(marketplace_name) AS "marketplaceName",
      SUM(sales)::float8 AS sales, SUM(paid_shipping)::float8 AS "paidShippingFee",
      SUM(same_sales)::float8 AS "samePeriodSales", SUM(same_shipping)::float8 AS "samePeriodShippingFee"
    FROM totals GROUP BY month, marketplace_id ORDER BY month, sales DESC
  `)
  return Array.isArray(result) ? result : ((result as { rows?: DashboardSalesRow[] }).rows ?? [])
}
