ALTER TABLE public.ssj_fund_events
  ADD COLUMN IF NOT EXISTS remittance_conversion jsonb;
