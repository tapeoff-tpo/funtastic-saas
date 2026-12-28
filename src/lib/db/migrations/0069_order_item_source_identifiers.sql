CREATE TABLE IF NOT EXISTS order_item_source_identifiers (
  order_item_id uuid PRIMARY KEY REFERENCES order_items(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  marketplace_id varchar(50) NOT NULL,
  marketplace_product_id varchar(100) NOT NULL,
  mapping_code_id uuid NOT NULL,
  component_sku varchar(100) NOT NULL,
  marketplace_option_id text NOT NULL,
  product_name text NOT NULL,
  option_text text,
  source_item_id text NOT NULL,
  source_account text NOT NULL,
  evidence_hash varchar(64) NOT NULL,
  verified_by uuid NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS order_item_source_identifier_origin_unique
  ON order_item_source_identifiers(user_id, marketplace_id, source_account, source_item_id);

ALTER TABLE order_item_source_identifiers ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  REVOKE ALL ON TABLE order_item_source_identifiers FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE order_item_source_identifiers FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE order_item_source_identifiers FROM authenticated;
  END IF;
END $$;
