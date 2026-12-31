-- 0082: Sales report snapshots, channel P&L rows, SKU contribution/margin rows, and monthly history
-- Non-destructive, idempotent, preserves 100% of existing data, zero PII columns,
-- RLS enabled, and zero PUBLIC/anon/authenticated table grants.

CREATE TABLE IF NOT EXISTS sales_report_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  report_month text NOT NULL
    CHECK (report_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  snapshot_key text NOT NULL,
  snapshot_type text NOT NULL DEFAULT 'excel_report'
    CHECK (snapshot_type IN ('excel_report', 'final_combined', 'live_aggregate', 'historical_summary')),
  title text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  as_of_date date NOT NULL,
  month_total_days integer NOT NULL CHECK (month_total_days BETWEEN 28 AND 31),
  progress_days integer NOT NULL CHECK (progress_days BETWEEN 0 AND 31),
  general_progress_rate numeric NOT NULL DEFAULT 0,
  coupang_rocket_rounds_total integer NOT NULL DEFAULT 9 CHECK (coupang_rocket_rounds_total >= 0),
  coupang_rocket_rounds_done integer NOT NULL DEFAULT 0 CHECK (coupang_rocket_rounds_done >= 0),
  coupang_progress_rate numeric NOT NULL DEFAULT 0,
  is_default boolean NOT NULL DEFAULT false,
  source_filename text,
  confirmed_sales_krw numeric NOT NULL DEFAULT 0,
  expected_remaining_sales_krw numeric NOT NULL DEFAULT 0,
  projected_month_sales_krw numeric NOT NULL DEFAULT 0,
  platform_fee_krw numeric NOT NULL DEFAULT 0,
  expected_settlement_krw numeric NOT NULL DEFAULT 0,
  projected_settlement_krw numeric NOT NULL DEFAULT 0,
  product_cost_krw numeric NOT NULL DEFAULT 0,
  vat_net_krw numeric NOT NULL DEFAULT 0,
  sales_vat_krw numeric NOT NULL DEFAULT 0,
  purchase_cost_vat_krw numeric NOT NULL DEFAULT 0,
  other_input_vat_krw numeric NOT NULL DEFAULT 0,
  parcel_count integer NOT NULL DEFAULT 0 CHECK (parcel_count >= 0),
  paid_shipping_krw numeric NOT NULL DEFAULT 0,
  actual_shipping_cost_krw numeric NOT NULL DEFAULT 0,
  box_cost_krw numeric NOT NULL DEFAULT 0,
  gross_profit_krw numeric NOT NULL DEFAULT 0,
  gross_profit_rate numeric NOT NULL DEFAULT 0,
  projected_gross_profit_krw numeric NOT NULL DEFAULT 0,
  sales_excl_shipping_krw numeric NOT NULL DEFAULT 0,
  net_sales_excl_shipping_krw numeric NOT NULL DEFAULT 0,
  profit_excl_shipping_krw numeric NOT NULL DEFAULT 0,
  profit_rate_excl_shipping numeric NOT NULL DEFAULT 0,
  prev_month_total_sales_krw numeric,
  prev_month_same_period_krw numeric,
  prev2_month_total_sales_krw numeric,
  prev2_month_same_period_krw numeric,
  prev_month_non_special_sales_krw numeric,
  projected_non_special_sales_krw numeric,
  new_product_sales_krw numeric NOT NULL DEFAULT 0,
  new_product_projected_sales_krw numeric NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start)
);

CREATE UNIQUE INDEX IF NOT EXISTS sales_report_snapshots_user_month_key_uniq
  ON sales_report_snapshots (user_id, report_month, snapshot_key);

CREATE INDEX IF NOT EXISTS sales_report_snapshots_user_month_default_idx
  ON sales_report_snapshots (user_id, report_month DESC, is_default DESC, as_of_date DESC);

CREATE TABLE IF NOT EXISTS sales_report_channel_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES sales_report_snapshots(id) ON DELETE CASCADE,
  row_order integer NOT NULL CHECK (row_order >= 0),
  channel_group text NOT NULL
    CHECK (channel_group IN ('B2B', 'SPECIAL', 'B2C')),
  sales_type_label text NOT NULL,
  site_name text NOT NULL,
  mall_name text,
  mall_account_id text,
  owner_entity text,
  excluded_from_subtotal boolean NOT NULL DEFAULT false,
  general_sales_krw numeric NOT NULL DEFAULT 0,
  always_event_sales_krw numeric NOT NULL DEFAULT 0,
  event_sales_krw numeric NOT NULL DEFAULT 0,
  paid_shipping_krw numeric NOT NULL DEFAULT 0,
  confirmed_sales_krw numeric NOT NULL DEFAULT 0,
  expected_remaining_sales_krw numeric NOT NULL DEFAULT 0,
  projected_month_sales_krw numeric NOT NULL DEFAULT 0,
  fee_rate numeric,
  platform_fee_krw numeric NOT NULL DEFAULT 0,
  expected_settlement_krw numeric NOT NULL DEFAULT 0,
  product_cost_krw numeric NOT NULL DEFAULT 0,
  vat_net_krw numeric NOT NULL DEFAULT 0,
  parcel_count integer NOT NULL DEFAULT 0 CHECK (parcel_count >= 0),
  actual_shipping_cost_krw numeric NOT NULL DEFAULT 0,
  box_cost_krw numeric NOT NULL DEFAULT 0,
  gross_profit_krw numeric NOT NULL DEFAULT 0,
  gross_profit_rate numeric NOT NULL DEFAULT 0,
  net_sales_excl_shipping_krw numeric NOT NULL DEFAULT 0,
  profit_excl_shipping_krw numeric NOT NULL DEFAULT 0,
  profit_rate_excl_shipping numeric NOT NULL DEFAULT 0,
  other_input_vat_krw numeric NOT NULL DEFAULT 0,
  purchase_cost_vat_krw numeric NOT NULL DEFAULT 0,
  sales_vat_krw numeric NOT NULL DEFAULT 0,
  recent_3m_avg_krw numeric,
  vs_recent_3m_ratio numeric,
  prev_month_sales_krw numeric,
  vs_prev_month_ratio numeric,
  prev_month_same_period_krw numeric,
  vs_prev_same_period_ratio numeric,
  order_count integer NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS sales_report_channel_rows_snapshot_order_uniq
  ON sales_report_channel_rows (snapshot_id, row_order);

CREATE INDEX IF NOT EXISTS sales_report_channel_rows_snapshot_group_idx
  ON sales_report_channel_rows (snapshot_id, channel_group);

CREATE TABLE IF NOT EXISTS sales_report_sku_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES sales_report_snapshots(id) ON DELETE CASCADE,
  sku text NOT NULL,
  product_name text NOT NULL,
  option_name text,
  quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  order_count integer NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  sales_krw numeric NOT NULL DEFAULT 0,
  platform_fee_krw numeric NOT NULL DEFAULT 0,
  unit_cost_krw numeric,
  latest_import_unit_cost_krw numeric,
  latest_import_batch_code text,
  product_cost_krw numeric NOT NULL DEFAULT 0,
  shipping_and_box_cost_krw numeric NOT NULL DEFAULT 0,
  net_profit_krw numeric NOT NULL DEFAULT 0,
  profit_rate numeric NOT NULL DEFAULT 0,
  contribution_share numeric NOT NULL DEFAULT 0,
  contribution_grade text NOT NULL DEFAULT 'F'
    CHECK (contribution_grade IN ('S', 'A', 'B', 'C', 'D', 'F', 'N')),
  margin_alert text NOT NULL DEFAULT 'normal'
    CHECK (margin_alert IN ('high', 'healthy', 'low', 'negative', 'normal')),
  is_new_product boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS sales_report_sku_rows_snapshot_sku_uniq
  ON sales_report_sku_rows (snapshot_id, sku);

CREATE INDEX IF NOT EXISTS sales_report_sku_rows_snapshot_grade_sales_idx
  ON sales_report_sku_rows (snapshot_id, contribution_grade, sales_krw DESC);

CREATE TABLE IF NOT EXISTS sales_report_monthly_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  report_month text NOT NULL
    CHECK (report_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  b2b_sales_krw numeric NOT NULL DEFAULT 0,
  special_sales_krw numeric NOT NULL DEFAULT 0,
  b2c_sales_krw numeric NOT NULL DEFAULT 0,
  shipping_sales_krw numeric NOT NULL DEFAULT 0,
  total_sales_krw numeric NOT NULL DEFAULT 0,
  gross_profit_krw numeric,
  gross_profit_rate numeric,
  expected_settlement_krw numeric,
  source text NOT NULL DEFAULT 'excel_history'
    CHECK (source IN ('excel_history', 'excel_report', 'final_combined', 'live_aggregate')),
  channel_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS sales_report_monthly_history_user_month_uniq
  ON sales_report_monthly_history (user_id, report_month);

CREATE INDEX IF NOT EXISTS sales_report_monthly_history_user_month_desc_idx
  ON sales_report_monthly_history (user_id, report_month DESC);

-- RLS and least-privilege hardening (matching 0072~0081)
ALTER TABLE sales_report_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_report_channel_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_report_sku_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_report_monthly_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE sales_report_snapshots FROM PUBLIC;
REVOKE ALL ON TABLE sales_report_channel_rows FROM PUBLIC;
REVOKE ALL ON TABLE sales_report_sku_rows FROM PUBLIC;
REVOKE ALL ON TABLE sales_report_monthly_history FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE sales_report_snapshots FROM anon;
    REVOKE ALL ON TABLE sales_report_channel_rows FROM anon;
    REVOKE ALL ON TABLE sales_report_sku_rows FROM anon;
    REVOKE ALL ON TABLE sales_report_monthly_history FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE sales_report_snapshots FROM authenticated;
    REVOKE ALL ON TABLE sales_report_channel_rows FROM authenticated;
    REVOKE ALL ON TABLE sales_report_sku_rows FROM authenticated;
    REVOKE ALL ON TABLE sales_report_monthly_history FROM authenticated;
  END IF;
END $$;
