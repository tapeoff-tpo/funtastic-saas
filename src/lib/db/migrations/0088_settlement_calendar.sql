-- 0088: Settlement Calendar Platform Master Rules & Monthly Actual/Projected Payout Entries
-- Non-destructive, idempotent, preserves 100% of existing data and legacy settlement tables,
-- RLS enabled, and zero PUBLIC/anon/authenticated table grants.

CREATE TABLE IF NOT EXISTS settlement_platform_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  external_key text,
  platform_code text NOT NULL,
  platform_name text NOT NULL,
  aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
  admin_url text,
  payout_basis text,
  business_reg_no text,
  requires_application boolean NOT NULL DEFAULT false,
  application_note text,
  invoice_method text NOT NULL DEFAULT '자동발행',
  requires_manual_invoice boolean NOT NULL DEFAULT false,
  payout_schedule_type text NOT NULL DEFAULT 'monthly_fixed',
  payout_day integer CHECK (payout_day IS NULL OR (payout_day >= 1 AND payout_day <= 31)),
  payout_delay_days integer NOT NULL DEFAULT 14 CHECK (payout_delay_days >= 0 AND payout_delay_days <= 180),
  commission_rate numeric(7,4),
  channel_group text,
  sort_order integer NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  source text NOT NULL DEFAULT 'daou_master',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS settlement_platform_rules_user_external_key_uniq
  ON settlement_platform_rules (user_id, external_key);

CREATE UNIQUE INDEX IF NOT EXISTS settlement_platform_rules_user_platform_code_uniq
  ON settlement_platform_rules (user_id, platform_code);

CREATE INDEX IF NOT EXISTS settlement_platform_rules_user_sort_idx
  ON settlement_platform_rules (user_id, sort_order, platform_name);

CREATE TABLE IF NOT EXISTS settlement_calendar_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  external_key text,
  platform_code text NOT NULL,
  platform_name text NOT NULL,
  raw_label text,
  source_month text CHECK (source_month IS NULL OR source_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  payout_date date NOT NULL,
  record_type text NOT NULL DEFAULT 'actual'
    CHECK (record_type IN ('actual', 'projected', 'manual')),
  expected_amount numeric(14,2) NOT NULL DEFAULT 0,
  actual_amount numeric(14,2),
  requires_application boolean NOT NULL DEFAULT false,
  application_status text NOT NULL DEFAULT 'not_required'
    CHECK (application_status IN ('not_required', 'pending', 'applied')),
  invoice_method text NOT NULL DEFAULT '자동발행',
  invoice_status text NOT NULL DEFAULT 'pending'
    CHECK (invoice_status IN ('pending', 'issued', 'auto', 'not_required')),
  deposit_status text NOT NULL DEFAULT 'pending'
    CHECK (deposit_status IN ('pending', 'confirmed', 'delayed', 'cancelled')),
  deposit_confirmed_at timestamptz,
  invoice_issued_at timestamptz,
  admin_url text,
  source text NOT NULL DEFAULT 'manual',
  memo text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS settlement_calendar_entries_user_external_key_uniq
  ON settlement_calendar_entries (user_id, external_key);

CREATE INDEX IF NOT EXISTS settlement_calendar_entries_user_payout_date_idx
  ON settlement_calendar_entries (user_id, payout_date);

CREATE INDEX IF NOT EXISTS settlement_calendar_entries_user_platform_date_idx
  ON settlement_calendar_entries (user_id, platform_code, payout_date);

CREATE INDEX IF NOT EXISTS settlement_calendar_entries_user_type_deposit_idx
  ON settlement_calendar_entries (user_id, record_type, deposit_status);

CREATE INDEX IF NOT EXISTS settlement_calendar_entries_user_source_month_idx
  ON settlement_calendar_entries (user_id, source_month);

-- RLS and least-privilege hardening (matching 0072~0087)
ALTER TABLE settlement_platform_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlement_calendar_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE settlement_platform_rules FROM PUBLIC;
REVOKE ALL ON TABLE settlement_calendar_entries FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE settlement_platform_rules FROM anon;
    REVOKE ALL ON TABLE settlement_calendar_entries FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE settlement_platform_rules FROM authenticated;
    REVOKE ALL ON TABLE settlement_calendar_entries FROM authenticated;
  END IF;
END $$;
