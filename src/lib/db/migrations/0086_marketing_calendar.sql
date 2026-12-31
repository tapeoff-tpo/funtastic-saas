-- 0086: Marketing calendar events for cross-channel promotions, mileage/ad supports,
-- margin guardrails, and idempotent bot synchronization.
-- Non-destructive, idempotent, preserves 100% of existing data,
-- RLS enabled, and zero PUBLIC/anon/authenticated grants.

CREATE TABLE IF NOT EXISTS marketing_calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  external_key text,
  title text NOT NULL,
  channel text NOT NULL,
  channel_code text NOT NULL DEFAULT 'other',
  event_type text NOT NULL DEFAULT '기획전',
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'scheduled',
  seller_burden_text text,
  margin_guardrail_text text,
  participating_sku_count integer CHECK (participating_sku_count IS NULL OR participating_sku_count >= 0),
  participating_skus_summary text,
  external_event_id text,
  description text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS marketing_calendar_events_user_external_key_uniq
  ON marketing_calendar_events (user_id, external_key);

CREATE INDEX IF NOT EXISTS marketing_calendar_events_user_date_range_idx
  ON marketing_calendar_events (user_id, start_date, end_date);

CREATE INDEX IF NOT EXISTS marketing_calendar_events_user_channel_idx
  ON marketing_calendar_events (user_id, channel_code);

CREATE INDEX IF NOT EXISTS marketing_calendar_events_user_status_idx
  ON marketing_calendar_events (user_id, status);

-- RLS and least-privilege hardening (matching 0072~0084)
ALTER TABLE marketing_calendar_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE marketing_calendar_events FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE marketing_calendar_events FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE marketing_calendar_events FROM authenticated;
  END IF;
END $$;
