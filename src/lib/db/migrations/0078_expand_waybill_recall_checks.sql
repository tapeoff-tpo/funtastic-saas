-- 0078: Expand CHECK constraints on cancelled_waybill_recalls from 0075/0076
-- to allow soldout/unshipped waybill block codes and Sabangnet unshipped source type.
-- Non-destructive, idempotent, preserves all existing rows, RLS enabled, zero PUBLIC/anon/authenticated grants.

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_block_reason_code_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_block_reason_code_check
  CHECK (
    block_reason_code IS NULL
    OR block_reason_code IN (
      'CANCELLED_ORDER_BLOCKED',
      'PARTIAL_CANCEL_BLOCKED',
      'UNSHIPPED_HOLD_BLOCKED',
      'DISCARDED_WAYBILL_BLOCKED'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_source_type_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_source_type_check
  CHECK (
    source_type IN (
      'saas_order',
      'external_preprint',
      'manual_office',
      'sabangnet_unshipped'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_recall_category_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_recall_category_check
  CHECK (
    recall_category IN ('cancel', 'partial_cancel', 'soldout_unshipped')
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_discarded_waybill_kind_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_discarded_waybill_kind_check
  CHECK (
    discarded_waybill_kind IS NULL
    OR discarded_waybill_kind IN ('cancelled_waybill', 'discarded_unshipped_waybill')
  );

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
