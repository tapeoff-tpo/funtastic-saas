CREATE TABLE IF NOT EXISTS historical_trade_rounds (
  user_id uuid NOT NULL,
  source_key text NOT NULL,
  shipment_date date NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY (user_id, source_key)
);

CREATE INDEX IF NOT EXISTS historical_trade_rounds_recent
  ON historical_trade_rounds (user_id, shipment_date DESC, source_key);
