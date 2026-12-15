ALTER TABLE public.quote_clients
  ADD COLUMN IF NOT EXISTS dormant boolean NOT NULL DEFAULT false;
