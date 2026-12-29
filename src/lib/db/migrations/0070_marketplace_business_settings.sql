CREATE TABLE IF NOT EXISTS marketplace_business_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  marketplace_id varchar(100) NOT NULL,
  system_marketplace_name varchar(100) NOT NULL DEFAULT '',
  sales_export_marketplace_id varchar(100) NOT NULL DEFAULT '',
  sales_fee_percent numeric(7, 4),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, marketplace_id)
);
