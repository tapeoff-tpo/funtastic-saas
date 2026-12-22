-- Manual CS records may exist before their source order is collected.
ALTER TABLE claims ALTER COLUMN order_id DROP NOT NULL;
