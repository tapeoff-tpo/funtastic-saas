-- 0087: Performance indexes for Product & Inventory Intelligence (`/analytics`, `/api/bot/analytics/product-intelligence`)
-- Non-destructive, idempotent (`IF NOT EXISTS`), zero schema mutations, zero PII.
-- NOTE: Saved locally for bundled production deployment (do not execute standalone on prod).

CREATE INDEX IF NOT EXISTS outbound_reflection_lines_user_status_date_sku_idx
  ON outbound_reflection_lines (user_id, reflection_status, shipment_date DESC, sku);

CREATE INDEX IF NOT EXISTS sales_report_sku_rows_user_sku_snapshot_idx
  ON sales_report_sku_rows (user_id, sku, snapshot_id);

CREATE INDEX IF NOT EXISTS channel_sales_lines_user_date_sku_idx
  ON channel_sales_lines (user_id, occurred_on DESC, source_sku);
