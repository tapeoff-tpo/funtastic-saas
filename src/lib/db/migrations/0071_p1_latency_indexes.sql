-- Execute each statement in autocommit mode, never in a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS claims_user_requested_at_idx ON claims (user_id, requested_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS claims_user_type_status_requested_at_idx ON claims (user_id, claim_type, claim_status, requested_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS inquiries_user_requested_at_idx ON inquiries (user_id, requested_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS mapping_sources_user_product_idx ON mapping_sources (user_id, marketplace_product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS product_variants_sku_idx ON product_variants (sku);
-- Analytics includes both ready and applied rows and references marketplace_id.
-- Drizzle 0.45 has no INCLUDE support; this definition is maintained in SQL.
CREATE INDEX CONCURRENTLY IF NOT EXISTS outbound_reflection_analytics_cover_idx ON outbound_reflection_lines (user_id, shipment_date) INCLUDE (sku, quantity, sales_amount, shipping_fee, source_order_number, source_key, marketplace_name, marketplace_id) WHERE reflection_status IN ('applied', 'ready') AND claim_type IS NULL;
