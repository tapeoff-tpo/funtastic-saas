-- 0077: Unified office recall (cancel + soldout unshipped), DaouOffice inbound schedules,
-- and zero-stock FIFO unshipped reprint queue.
-- Non-destructive only: IF NOT EXISTS additions, RLS enabled, zero PUBLIC/anon/authenticated grants.

-- 1. Extend cancelled_waybill_recalls with unified cancel + soldout/unshipped metadata
ALTER TABLE cancelled_waybill_recalls
  ADD COLUMN IF NOT EXISTS recall_category varchar(40) NOT NULL DEFAULT 'cancel',
  ADD COLUMN IF NOT EXISTS cancel_approval_ready boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS discarded_waybill_kind varchar(40),
  ADD COLUMN IF NOT EXISTS external_sku varchar(100),
  ADD COLUMN IF NOT EXISTS external_recipient_name varchar(200),
  ADD COLUMN IF NOT EXISTS external_shipping_address text;

CREATE INDEX IF NOT EXISTS cancelled_waybill_recalls_user_category_status_idx
  ON cancelled_waybill_recalls (user_id, recall_category, recall_status, updated_at DESC);

-- 2. DaouOffice / manual inbound schedules (independent from /inventory current stock)
CREATE TABLE IF NOT EXISTS inbound_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  schedule_key varchar(150) NOT NULL,
  title text NOT NULL,
  expected_date date NOT NULL,
  source varchar(40) NOT NULL DEFAULT 'daouoffice'
    CHECK (source IN ('daouoffice', 'manual', 'trade_board')),
  status varchar(30) NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'arrived', 'cancelled')),
  notes text,
  registered_by varchar(120),
  raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS inbound_schedules_user_key_uniq
  ON inbound_schedules (user_id, schedule_key);

CREATE INDEX IF NOT EXISTS inbound_schedules_user_date_status_idx
  ON inbound_schedules (user_id, expected_date, status);

CREATE TABLE IF NOT EXISTS inbound_schedule_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES inbound_schedules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  sku varchar(100),
  product_code varchar(100),
  barcode varchar(120),
  product_name text NOT NULL,
  normalized_product_name text NOT NULL DEFAULT '',
  option_name text,
  expected_qty integer NOT NULL CHECK (expected_qty >= 0),
  box_count integer,
  memo text,
  raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inbound_schedule_items_schedule_idx
  ON inbound_schedule_items (schedule_id);

CREATE INDEX IF NOT EXISTS inbound_schedule_items_user_sku_idx
  ON inbound_schedule_items (user_id, sku);

CREATE INDEX IF NOT EXISTS inbound_schedule_items_user_product_idx
  ON inbound_schedule_items (user_id, product_id);

-- 3. Unshipped reprint queue (FIFO allocation against inbound schedules before inventory sync)
CREATE TABLE IF NOT EXISTS unshipped_reprint_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  status varchar(40) NOT NULL DEFAULT 'awaiting_inbound_reprint'
    CHECK (status IN ('awaiting_inbound_reprint', 'ready_for_reprint', 'reprinted', 'cancelled_excluded')),
  origin_type varchar(40) NOT NULL DEFAULT 'soldout_unshipped'
    CHECK (origin_type IN ('soldout_unshipped', 'partial_cancel_remainder', 'sabangnet_unshipped')),
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  marketplace_id varchar(50) NOT NULL,
  marketplace_order_id varchar(200) NOT NULL,
  discarded_tracking_number varchar(100) NOT NULL,
  normalized_discarded_tracking_number varchar(100) NOT NULL,
  new_tracking_number varchar(100),
  ordered_at timestamptz,
  recalled_at timestamptz NOT NULL DEFAULT now(),
  recalled_by uuid,
  recalled_by_label varchar(120),
  ready_at timestamptz,
  reprinted_at timestamptz,
  cancelled_excluded_at timestamptz,
  recipient_name varchar(200),
  shipping_address text,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  memo text,
  raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS unshipped_reprint_queue_user_waybill_order_uniq
  ON unshipped_reprint_queue (user_id, normalized_discarded_tracking_number, marketplace_id, marketplace_order_id);

CREATE INDEX IF NOT EXISTS unshipped_reprint_queue_user_status_fifo_idx
  ON unshipped_reprint_queue (user_id, status, ordered_at, recalled_at, created_at);

CREATE INDEX IF NOT EXISTS unshipped_reprint_queue_user_order_idx
  ON unshipped_reprint_queue (user_id, order_id);

-- 4. RLS and least-privilege hardening (matching 0072/0075/0076)
ALTER TABLE cancelled_waybill_recalls ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_schedule_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE unshipped_reprint_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE cancelled_waybill_recalls FROM PUBLIC;
REVOKE ALL ON TABLE inbound_schedules FROM PUBLIC;
REVOKE ALL ON TABLE inbound_schedule_items FROM PUBLIC;
REVOKE ALL ON TABLE unshipped_reprint_queue FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE cancelled_waybill_recalls FROM anon;
    REVOKE ALL ON TABLE inbound_schedules FROM anon;
    REVOKE ALL ON TABLE inbound_schedule_items FROM anon;
    REVOKE ALL ON TABLE unshipped_reprint_queue FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE cancelled_waybill_recalls FROM authenticated;
    REVOKE ALL ON TABLE inbound_schedules FROM authenticated;
    REVOKE ALL ON TABLE inbound_schedule_items FROM authenticated;
    REVOKE ALL ON TABLE unshipped_reprint_queue FROM authenticated;
  END IF;
END $$;
