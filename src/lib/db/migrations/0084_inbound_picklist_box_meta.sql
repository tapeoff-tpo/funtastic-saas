-- 0084: Add unloading picklist box/pallet/location metadata to inbound_schedule_items
-- Non-destructive, idempotent (safe to run multiple times), preserves 100% of existing rows.
-- RLS enabled, zero PUBLIC/anon/authenticated grants (matching 0077/0080/0081).

ALTER TABLE inbound_schedule_items
  ADD COLUMN IF NOT EXISTS box_no text,
  ADD COLUMN IF NOT EXISTS pallet_tag text,
  ADD COLUMN IF NOT EXISTS location text;

CREATE INDEX IF NOT EXISTS inbound_schedule_items_user_box_idx
  ON inbound_schedule_items (user_id, box_no)
  WHERE box_no IS NOT NULL;

-- Re-assert RLS and least-privilege hardening
ALTER TABLE inbound_schedule_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE inbound_schedule_items FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE inbound_schedule_items FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE inbound_schedule_items FROM authenticated;
  END IF;
END $$;
