-- Execute each statement in autocommit mode, never in a transaction block.
-- Partial index on non-archived price-table rows eliminates TOAST raw_data reads
-- and prevents PostgreSQL planner row=1 misestimates on NOT (raw_data ? '__priceTableArchive').
CREATE INDEX CONCURRENTLY IF NOT EXISTS analytics_price_table_rows_user_sheet_active_idx
  ON analytics_price_table_rows (user_id, source_sheet_name)
  WHERE NOT (raw_data ? '__priceTableArchive');
