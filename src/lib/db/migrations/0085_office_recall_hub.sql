-- 0085: Office Recall Hub (/shipping/office-recall) + Warehouse Return/Exchange Inspection Pipeline
-- Non-destructive extension of cancelled_waybill_recalls for:
--   1. 4-category auto-classification ('cancel', 'unshipped_soldout', 'exchange_return', 'special_review')
--   2. Bot follow-up status tracking (including 'in_progress') & undo audit trail
--   3. Exchange/return warehouse physical inspection (normal_remorse vs issue_flagged),
--      site auto-processing / hold_issue escalation, Sabangnet claim status, and restock tracking
--   4. Safe idempotent backfill of all existing rows
-- Preserves 100% of existing rows, RLS enabled, zero PUBLIC/anon/authenticated grants.

-- 1. Add new columns non-destructively
ALTER TABLE cancelled_waybill_recalls
  ADD COLUMN IF NOT EXISTS office_category varchar(40) NOT NULL DEFAULT 'cancel',
  ADD COLUMN IF NOT EXISTS office_sub_reason varchar(80),
  ADD COLUMN IF NOT EXISTS classification_reason text,
  ADD COLUMN IF NOT EXISTS classification_source varchar(30) NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS sabangnet_order_id varchar(200),
  ADD COLUMN IF NOT EXISTS matched_inbound_date date,
  ADD COLUMN IF NOT EXISTS exchange_return_status varchar(30) NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS exchange_return_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS special_review_status varchar(30) NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS special_review_note text,
  ADD COLUMN IF NOT EXISTS special_review_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS linked_claim_id uuid,
  ADD COLUMN IF NOT EXISTS linked_inquiry_id uuid,
  ADD COLUMN IF NOT EXISTS exchange_return_claim_type varchar(30),
  ADD COLUMN IF NOT EXISTS customer_claim_reason text,
  ADD COLUMN IF NOT EXISTS customer_claims_seller_fault boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS warehouse_inspection_status varchar(30) NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS warehouse_inspected_at timestamptz,
  ADD COLUMN IF NOT EXISTS warehouse_inspected_by uuid,
  ADD COLUMN IF NOT EXISTS warehouse_inspected_by_label varchar(120),
  ADD COLUMN IF NOT EXISTS warehouse_issue_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS warehouse_memo text,
  ADD COLUMN IF NOT EXISTS warehouse_media_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS restock_eligible boolean,
  ADD COLUMN IF NOT EXISTS site_process_status varchar(30) NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS site_processed_at timestamptz,
  ADD COLUMN IF NOT EXISTS site_process_note text,
  ADD COLUMN IF NOT EXISTS sabangnet_claim_status varchar(30) NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS sabangnet_claim_processed_at timestamptz,
  ADD COLUMN IF NOT EXISTS restock_status varchar(30) NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS undone_at timestamptz,
  ADD COLUMN IF NOT EXISTS undone_by uuid,
  ADD COLUMN IF NOT EXISTS undone_by_label varchar(120),
  ADD COLUMN IF NOT EXISTS undone_reason text,
  ADD COLUMN IF NOT EXISTS webhook_notified_at timestamptz,
  ADD COLUMN IF NOT EXISTS webhook_last_event varchar(80);

-- 2. Safely backfill existing rows (only rows not yet classified by 0085, ensuring idempotency)
UPDATE cancelled_waybill_recalls
SET
  office_category = CASE
    WHEN recall_category = 'soldout_unshipped' OR source_type = 'sabangnet_unshipped' THEN 'unshipped_soldout'
    WHEN recall_category = 'partial_cancel' OR block_reason_code = 'PARTIAL_CANCEL_BLOCKED' THEN 'special_review'
    WHEN recall_category = 'exchange_return' THEN 'exchange_return'
    WHEN recall_category = 'special_review' THEN 'special_review'
    ELSE 'cancel'
  END,
  office_sub_reason = CASE
    WHEN recall_category = 'soldout_unshipped' OR source_type = 'sabangnet_unshipped' THEN 'pre_registered_unshipped'
    WHEN recall_category = 'partial_cancel' OR block_reason_code = 'PARTIAL_CANCEL_BLOCKED' THEN 'partial_bundle_conflict'
    WHEN recall_category = 'exchange_return' THEN 'exchange_claim'
    WHEN recall_category = 'special_review' THEN 'unmatched_waybill'
    WHEN source_type IN ('external_preprint', 'manual_office') THEN 'pre_registered_cancel'
    ELSE 'order_cancelled'
  END,
  classification_reason = COALESCE(
    NULLIF(TRIM(classification_reason), ''),
    NULLIF(TRIM(external_reason), ''),
    CASE
      WHEN recall_category = 'soldout_unshipped' OR source_type = 'sabangnet_unshipped' THEN '사방넷 미발송장 등록건'
      WHEN recall_category = 'partial_cancel' OR block_reason_code = 'PARTIAL_CANCEL_BLOCKED' THEN '합포장 부분취소 — 잔여 정상 품목 재출력 확인 필요'
      ELSE '취소 차단 등록 송장'
    END
  ),
  special_review_status = CASE
    WHEN recall_category IN ('partial_cancel', 'special_review') OR block_reason_code = 'PARTIAL_CANCEL_BLOCKED'
      THEN CASE WHEN special_review_status = 'not_applicable' THEN 'pending_bot' ELSE special_review_status END
    ELSE special_review_status
  END,
  exchange_return_status = CASE
    WHEN recall_category = 'exchange_return'
      THEN CASE WHEN exchange_return_status = 'not_applicable' THEN 'pending' ELSE exchange_return_status END
    ELSE exchange_return_status
  END,
  warehouse_inspection_status = CASE
    WHEN recall_category = 'exchange_return'
      THEN CASE WHEN warehouse_inspection_status = 'not_applicable' THEN 'pending' ELSE warehouse_inspection_status END
    ELSE warehouse_inspection_status
  END
WHERE office_sub_reason IS NULL;

-- 3. Expand CHECK constraints safely (drop if exists + recreate) so all new statuses & categories succeed
ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_recall_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_recall_status_check
  CHECK (recall_status IN ('pending', 'recalled_and_discarded', 'undone'));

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
      'DISCARDED_WAYBILL_BLOCKED',
      'EXCHANGE_RETURN_BLOCKED',
      'SPECIAL_REVIEW_BLOCKED'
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
      'sabangnet_unshipped',
      'unmatched_unknown',
      'office_scan',
      'warehouse_return_scan'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_recall_category_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_recall_category_check
  CHECK (
    recall_category IN (
      'cancel',
      'partial_cancel',
      'soldout_unshipped',
      'exchange_return',
      'special_review'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_office_category_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_office_category_check
  CHECK (
    office_category IN (
      'cancel',
      'unshipped_soldout',
      'exchange_return',
      'special_review'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_classification_source_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_classification_source_check
  CHECK (
    classification_source IN (
      'auto',
      'manual_scan',
      'manual_reclassify',
      'bot_reclassify',
      'warehouse_scan'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_discarded_waybill_kind_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_discarded_waybill_kind_check
  CHECK (
    discarded_waybill_kind IS NULL
    OR discarded_waybill_kind IN (
      'cancelled_waybill',
      'discarded_unshipped_waybill',
      'exchange_return_waybill',
      'special_review_waybill'
    )
  );

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_sabangnet_cancel_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_sabangnet_cancel_status_check
  CHECK (sabangnet_cancel_status IN ('pending', 'in_progress', 'completed', 'failed', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_mall_cancel_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_mall_cancel_status_check
  CHECK (mall_cancel_status IN ('pending', 'in_progress', 'completed', 'failed', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_cj_cancel_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_cj_cancel_status_check
  CHECK (cj_cancel_status IN ('pending', 'in_progress', 'completed', 'failed', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_exchange_return_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_exchange_return_status_check
  CHECK (exchange_return_status IN ('pending', 'in_progress', 'completed', 'failed', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_special_review_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_special_review_status_check
  CHECK (special_review_status IN ('pending_bot', 'bot_investigating', 'resolved', 'not_applicable'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_claim_type_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_claim_type_check
  CHECK (exchange_return_claim_type IS NULL OR exchange_return_claim_type IN ('return', 'exchange'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_warehouse_inspection_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_warehouse_inspection_status_check
  CHECK (warehouse_inspection_status IN ('not_applicable', 'pending', 'normal_remorse', 'issue_flagged'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_site_process_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_site_process_status_check
  CHECK (site_process_status IN ('not_applicable', 'pending', 'auto_processing', 'completed', 'hold_issue', 'failed'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_sabangnet_claim_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_sabangnet_claim_status_check
  CHECK (sabangnet_claim_status IN ('not_applicable', 'pending', 'in_progress', 'completed', 'failed'));

ALTER TABLE cancelled_waybill_recalls
  DROP CONSTRAINT IF EXISTS cancelled_waybill_recalls_restock_status_check;

ALTER TABLE cancelled_waybill_recalls
  ADD CONSTRAINT cancelled_waybill_recalls_restock_status_check
  CHECK (restock_status IN ('not_applicable', 'pending', 'completed', 'blocked_defective'));

-- 4. Indexes for Office Recall Hub & Warehouse Return/Exchange Inspection queries
CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_office_cat_idx
  ON cancelled_waybill_recalls (user_id, office_category, recall_status, updated_at DESC);

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_special_idx
  ON cancelled_waybill_recalls (user_id, special_review_status, updated_at DESC)
  WHERE office_category = 'special_review';

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_inspection_idx
  ON cancelled_waybill_recalls (user_id, warehouse_inspection_status, site_process_status, updated_at DESC)
  WHERE office_category = 'exchange_return';

-- 5. RLS and least-privilege hardening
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
