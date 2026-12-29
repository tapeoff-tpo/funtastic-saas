-- Snapshot is populated only when an item is newly confirmed; historical rows
-- are intentionally not backfilled from mutable mapping rules.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS locked_components jsonb;
