-- Preserve the imported source customer group and Funtastic account separately
-- from customer memo/address. Existing values and rows remain untouched.
ALTER TABLE quote_clients
  ADD COLUMN IF NOT EXISTS client_group text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS funtastic_id text NOT NULL DEFAULT '';
