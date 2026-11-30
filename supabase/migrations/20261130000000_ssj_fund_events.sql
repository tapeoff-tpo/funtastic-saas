CREATE TABLE IF NOT EXISTS public.ssj_fund_events (
  workspace_id uuid NOT NULL,
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opening', 'advance', 'remittance')),
  account_cents bigint NOT NULL CHECK (account_cents BETWEEN 0 AND 100000000000),
  debt_cents bigint NOT NULL CHECK (debt_cents BETWEEN 0 AND 100000000000),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL,
  memo text,
  opening_unpaid_keys jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (workspace_id, event_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ssj_fund_one_opening
  ON public.ssj_fund_events (workspace_id) WHERE kind = 'opening';
ALTER TABLE public.ssj_fund_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ssj_fund_events FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.ssj_fund_bulk_payments (
  workspace_id uuid NOT NULL,
  purchase_key text NOT NULL,
  amount_cents bigint CHECK (amount_cents >= 0),
  paid_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, purchase_key)
);
ALTER TABLE public.ssj_fund_bulk_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ssj_fund_bulk_payments FROM PUBLIC, anon, authenticated;
