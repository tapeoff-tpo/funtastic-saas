-- 0080: Trade shipment 4-stage operational pipeline
-- (Cargo specs & loading type -> UNI-PASS customs clearance -> Freight24 competitive dispatch -> Pickle driver call & ETA).
-- Non-destructive, idempotent, preserves 100% of existing rows, RLS enabled, zero PUBLIC/anon/authenticated grants.

CREATE TABLE IF NOT EXISTS trade_shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  china_outbound_shipment_id uuid REFERENCES china_outbound_shipments(id) ON DELETE SET NULL,
  shipment_code varchar(120),
  title text NOT NULL DEFAULT '',

  -- Stage 1: Shipping specs, cargo volume, and loading type
  bl_number varchar(120),
  normalized_bl_number varchar(120),
  departure_date date,
  expected_arrival_date date,
  carton_count integer CHECK (carton_count IS NULL OR carton_count >= 0),
  cbm numeric(12, 3) CHECK (cbm IS NULL OR cbm >= 0),
  gross_weight_kg numeric(12, 3) CHECK (gross_weight_kg IS NULL OR gross_weight_kg >= 0),
  loading_type varchar(30) NOT NULL DEFAULT 'pallet'
    CHECK (loading_type IN ('bulk_manual', 'pallet')),
  forwarder_name varchar(200),
  origin_port varchar(120),
  destination_port varchar(120),

  -- Stage 2: UNI-PASS customs clearance status
  customs_status varchar(30) NOT NULL DEFAULT 'pending'
    CHECK (customs_status IN ('pending', 'in_clearance', 'cleared', 'hold')),
  customs_cleared_at timestamptz,
  cargo_mt_no varchar(120),
  customs_progress_summary text,
  customs_synced_at timestamptz,
  customs_raw_payload jsonb,

  -- Stage 3: Freight24 (15887924.com) competitive dispatch & agreed fare
  dispatch_status varchar(30) NOT NULL DEFAULT 'none'
    CHECK (dispatch_status IN ('none', 'quoted', 'registered', 'assigned', 'driver_confirmed', 'cancelled', 'completed')),
  freight24_order_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  confirmed_vehicle_type varchar(120),
  confirmed_tonnage varchar(80),
  initial_fare_krw integer CHECK (initial_fare_krw IS NULL OR initial_fare_krw >= 0),
  agreed_fare_krw integer CHECK (agreed_fare_krw IS NULL OR agreed_fare_krw >= 0),
  driver_name varchar(120),
  vehicle_number varchar(80),
  driver_phone_masked varchar(60),

  -- Stage 4: Pickle.app driver call result & pickup/arrival ETA
  pickle_call_status varchar(30) NOT NULL DEFAULT 'none'
    CHECK (pickle_call_status IN ('none', 'pending', 'calling', 'completed', 'no_answer', 'declined', 'failed')),
  bulk_manual_confirmed boolean,
  pickup_location varchar(200) NOT NULL DEFAULT '인천 항동7가',
  pickup_eta timestamptz,
  arrival_location varchar(200) NOT NULL DEFAULT '광주 직동창고',
  arrival_eta timestamptz,
  call_summary text,
  pickle_called_at timestamptz,

  -- Metadata
  memo text,
  source varchar(40) NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'bot', 'china_outbound', 'unipass')),
  updated_by varchar(120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS trade_shipments_user_bl_uniq
  ON trade_shipments (user_id, normalized_bl_number)
  WHERE normalized_bl_number IS NOT NULL AND normalized_bl_number <> '';

CREATE UNIQUE INDEX IF NOT EXISTS trade_shipments_user_china_shipment_uniq
  ON trade_shipments (user_id, china_outbound_shipment_id)
  WHERE china_outbound_shipment_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS trade_shipments_user_code_uniq
  ON trade_shipments (user_id, shipment_code)
  WHERE shipment_code IS NOT NULL AND shipment_code <> '';

CREATE INDEX IF NOT EXISTS trade_shipments_user_pipeline_idx
  ON trade_shipments (user_id, customs_status, dispatch_status, expected_arrival_date DESC, updated_at DESC);

-- RLS and least-privilege hardening (matching 0072/0075/0076/0077/0079)
ALTER TABLE trade_shipments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE trade_shipments FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE trade_shipments FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE trade_shipments FROM authenticated;
  END IF;
END $$;
