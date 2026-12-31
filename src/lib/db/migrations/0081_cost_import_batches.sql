-- 0081: Import cost review batches & per-line item records
-- Supports multi-batch landed cost review, anomaly alerts, multi-box duplicate SKUs within a batch
-- via UNIQUE (batch_id, line_no), and explicit human [확정] approval before updating products master cost.
-- Non-destructive, idempotent, preserves 100% of existing rows, RLS enabled, zero PUBLIC/anon/authenticated grants.

CREATE TABLE IF NOT EXISTS cost_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  batch_code text NOT NULL,
  title text NOT NULL,
  arrival_date date,
  loading_type text NOT NULL DEFAULT 'pallet'
    CHECK (loading_type IN ('pallet', 'bulk_manual', 'ssj_separate')),
  total_bl_cbm numeric,
  namhwa_total_krw bigint,
  import_vat_krw bigint,
  inland_transport_krw bigint,
  allocated_logistics_ad1_krw bigint,
  is_provisional boolean NOT NULL DEFAULT false,
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'partially_confirmed', 'confirmed')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS cost_import_batches_user_code_uniq
  ON cost_import_batches (user_id, batch_code);

CREATE INDEX IF NOT EXISTS cost_import_batches_user_arrival_idx
  ON cost_import_batches (user_id, arrival_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS cost_import_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  batch_id uuid NOT NULL REFERENCES cost_import_batches(id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no >= 1),
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  box_no text,
  box_count integer,
  pallet_tag text,
  sku text NOT NULL,
  product_name text NOT NULL,
  option_name text,
  quantity integer NOT NULL CHECK (quantity >= 0),
  warehouse_type text,
  location text,
  weight_kg numeric,
  raw_cbm numeric,
  allocated_cbm numeric,
  exchange_rate numeric,
  unit_price_cny numeric,
  unit_price_krw numeric,
  cn_shipping_unit_cny numeric,
  cn_shipping_unit_krw numeric,
  kr_logistics_total_krw numeric,
  kr_logistics_unit_krw numeric,
  calculated_unit_cost_krw numeric NOT NULL,
  previous_unit_cost_krw numeric,
  diff_krw numeric,
  diff_pct numeric,
  anomaly_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  anomaly_note text,
  price_source text,
  confirm_status text NOT NULL DEFAULT 'pending'
    CHECK (confirm_status IN ('pending', 'confirmed', 'held')),
  confirmed_at timestamptz,
  confirmed_by text,
  applied_master_cost_before_krw numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Deliberately unique on (batch_id, line_no) — NOT (batch_id, sku) — so same-SKU multi-box rows
-- inside one batch are stored 100% losslessly without collisions.
CREATE UNIQUE INDEX IF NOT EXISTS cost_import_batch_items_batch_line_uniq
  ON cost_import_batch_items (batch_id, line_no);

CREATE INDEX IF NOT EXISTS cost_import_batch_items_user_sku_idx
  ON cost_import_batch_items (user_id, sku);

CREATE INDEX IF NOT EXISTS cost_import_batch_items_user_confirm_status_idx
  ON cost_import_batch_items (user_id, confirm_status);

-- RLS and least-privilege hardening (matching 0072/0075/0076/0077/0079/0080)
ALTER TABLE cost_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_import_batch_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE cost_import_batches FROM PUBLIC;
REVOKE ALL ON TABLE cost_import_batch_items FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE cost_import_batches FROM anon;
    REVOKE ALL ON TABLE cost_import_batch_items FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE cost_import_batches FROM authenticated;
    REVOKE ALL ON TABLE cost_import_batch_items FROM authenticated;
  END IF;
END $$;
