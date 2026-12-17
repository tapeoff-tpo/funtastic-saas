ALTER TABLE public.ssj_fund_events
  DROP CONSTRAINT ssj_fund_events_kind_check,
  ADD CONSTRAINT ssj_fund_events_kind_check
    CHECK (kind IN ('opening', 'advance', 'remittance', 'other')),
  DROP CONSTRAINT ssj_fund_events_account_cents_check,
  ADD CONSTRAINT ssj_fund_events_account_cents_check
    CHECK (account_cents BETWEEN (CASE WHEN kind = 'other' THEN -100000000000 ELSE 0 END) AND 100000000000);
