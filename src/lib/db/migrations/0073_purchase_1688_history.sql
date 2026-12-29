CREATE TABLE IF NOT EXISTS purchase_1688_history (
  user_id uuid NOT NULL,
  sku varchar(100) NOT NULL,
  order_number varchar(40) NOT NULL CHECK (order_number ~ '^[1-9][0-9]{9,39}$'),
  purchase_date date,
  option_name varchar(200),
  quantity integer CHECK (quantity > 0),
  unit_price_cny numeric(12, 2) CHECK (unit_price_cny > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, sku, order_number)
);

ALTER TABLE purchase_1688_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE purchase_1688_history FROM PUBLIC;
