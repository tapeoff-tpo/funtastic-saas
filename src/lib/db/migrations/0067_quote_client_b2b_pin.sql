ALTER TABLE public.quote_clients
  ADD COLUMN IF NOT EXISTS b2b_pin varchar(5);
