-- Non-destructive cancelled waybill recall & logistics scan hard-block tracking.
-- Preserves all existing orders, shipments, claims, and scan_logs data untouched.

CREATE TABLE IF NOT EXISTS cancelled_waybill_recalls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  normalized_tracking_number varchar(100) NOT NULL,
  tracking_number varchar(100) NOT NULL,
  recall_status varchar(40) NOT NULL DEFAULT 'pending'
    CHECK (recall_status IN ('pending', 'recalled_and_discarded')),
  block_reason_code varchar(40)
    CHECK (block_reason_code IS NULL OR block_reason_code IN ('CANCELLED_ORDER_BLOCKED', 'PARTIAL_CANCEL_BLOCKED')),
  logistics_blocked_at timestamptz,
  logistics_blocked_count integer NOT NULL DEFAULT 0 CHECK (logistics_blocked_count >= 0),
  logistics_blocked_by uuid,
  recalled_at timestamptz,
  recalled_by uuid,
  recalled_by_label varchar(120),
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_tracking_uniq
  ON cancelled_waybill_recalls (user_id, normalized_tracking_number);

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_status_updated_idx
  ON cancelled_waybill_recalls (user_id, recall_status, updated_at DESC);

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_recalled_at_idx
  ON cancelled_waybill_recalls (user_id, recalled_at DESC)
  WHERE recall_status = 'recalled_and_discarded';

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
