-- 0079: Add Sabangnet/Mall/CJ cancel follow-up status tracking columns to cancelled_waybill_recalls.
-- Non-destructive, idempotent, preserves all existing rows, RLS enabled, zero PUBLIC/anon/authenticated grants.

ALTER TABLE cancelled_waybill_recalls
  ADD COLUMN IF NOT EXISTS sabangnet_cancel_status varchar(30) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS sabangnet_cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS sabangnet_cancel_error text,
  ADD COLUMN IF NOT EXISTS mall_cancel_status varchar(30) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS mall_cancel_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS mall_cancel_error text,
  ADD COLUMN IF NOT EXISTS cj_cancel_status varchar(30) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS cj_cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_followup_error text,
  ADD COLUMN IF NOT EXISTS cancel_followup_note text,
  ADD COLUMN IF NOT EXISTS cancel_followup_updated_by varchar(120),
  ADD COLUMN IF NOT EXISTS cancel_followup_updated_at timestamptz;

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_sabangnet_cancel_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_sabangnet_cancel_status_check
  CHECK (sabangnet_cancel_status IN ('pending', 'completed', 'failed', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_mall_cancel_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_mall_cancel_status_check
  CHECK (mall_cancel_status IN ('pending', 'completed', 'failed', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_cj_cancel_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_cj_cancel_status_check
  CHECK (cj_cancel_status IN ('pending', 'completed', 'failed', 'not_applicable'));

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_followup_idx
  ON cancelled_waybill_recalls (user_id, recall_status, cancel_approval_ready, sabangnet_cancel_status, mall_cancel_status)
  WHERE recall_status = 'recalled_and_discarded' AND cancel_approval_ready = true;

ALTER TABLE cancelled_waybill_recalls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE cancelled_waybill_recalls FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE cancelled_waybill_recalls FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE cancelled_waybill_recalls FROM authenticated;
  END IF;
END $$;
