-- Non-destructive extension of cancelled_waybill_recalls to support external / Sabangnet
-- pre-printed cancelled waybills even before shipment upload or when source orders are absent (e.g. Ownerclan).

ALTER TABLE cancelled_waybill_recalls
  ADD COLUMN IF NOT EXISTS source_type varchar(40) NOT NULL DEFAULT 'saas_order'
    CHECK (source_type IN ('saas_order', 'external_preprint', 'manual_office')),
  ADD COLUMN IF NOT EXISTS external_marketplace_id varchar(50),
  ADD COLUMN IF NOT EXISTS external_marketplace_order_id varchar(200),
  ADD COLUMN IF NOT EXISTS external_order_id uuid,
  ADD COLUMN IF NOT EXISTS external_product_name text,
  ADD COLUMN IF NOT EXISTS external_option_name text,
  ADD COLUMN IF NOT EXISTS external_quantity integer
    CHECK (external_quantity IS NULL OR external_quantity > 0),
  ADD COLUMN IF NOT EXISTS external_cancel_status varchar(40),
  ADD COLUMN IF NOT EXISTS external_reason text,
  ADD COLUMN IF NOT EXISTS registered_by varchar(120),
  ADD COLUMN IF NOT EXISTS registered_at timestamptz;

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_source_status_idx
  ON cancelled_waybill_recalls (user_id, source_type, recall_status, updated_at DESC);

ALTER TABLE cancelled_waybill_recalls ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  REVOKE ALL ON TABLE cancelled_waybill_recalls FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE cancelled_waybill_recalls FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE cancelled_waybill_recalls FROM authenticated;
  END IF;
END $$;
