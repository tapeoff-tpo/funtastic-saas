-- 0083: Quarantine certifications, overseas manufacturers (2-year), MFDS precision/random (+5-year) certs,
-- SKU clearance mappings (lossless multi-row per SKU via source_sheet + row_no), prohibited items,
-- and UNI-PASS non-MFDS (plant/KC/radio) requirement approvals.
-- Non-destructive, idempotent, preserves 100% of existing rows, RLS enabled, zero PUBLIC/anon/authenticated grants.

-- 1. Overseas manufacturers (해외제조업소 2년 주기)
CREATE TABLE IF NOT EXISTS quarantine_manufacturers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  manufacturer_code varchar(60) NOT NULL,
  manufacturer_name_en text NOT NULL DEFAULT '',
  country varchar(80) NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  first_registered_at date,
  last_renewed_at date,
  latest_civil_app_no varchar(80),
  expires_at date,
  days_remaining integer,
  status text NOT NULL DEFAULT '유효',
  total_declarations integer NOT NULL DEFAULT 0,
  declarations_2026 integer NOT NULL DEFAULT 0,
  linked_sku_count integer NOT NULL DEFAULT 0,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quarantine_manufacturers_user_code_uniq
  ON quarantine_manufacturers (user_id, manufacturer_code);

CREATE INDEX IF NOT EXISTS quarantine_manufacturers_user_expires_idx
  ON quarantine_manufacturers (user_id, expires_at);

-- 2. MFDS food-contact utensil/container certifications (정밀 및 무작위 표본검사 +5년 연장)
CREATE TABLE IF NOT EXISTS quarantine_certifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  receipt_no varchar(80) NOT NULL,
  approval_no varchar(120),
  inspection_type varchar(40) NOT NULL DEFAULT '정밀',
  manufacturer_code varchar(60),
  manufacturer_name_en text,
  product_name_en text,
  product_name_ko text,
  material_color_group text,
  hsk_code varchar(40),
  net_weight_kg numeric(12, 3),
  is_100kg_qualified boolean NOT NULL DEFAULT false,
  receipt_date date,
  approved_at date,
  initial_expires_at date,
  random_inspection_rcno varchar(80),
  random_approved_at date,
  all_random_hits jsonb NOT NULL DEFAULT '[]'::jsonb,
  effective_expires_at date,
  days_remaining integer,
  status text NOT NULL DEFAULT '유효',
  is_extended_by_random boolean NOT NULL DEFAULT false,
  customs_reuse_count integer NOT NULL DEFAULT 0,
  last_used_at date,
  linked_sku_count integer NOT NULL DEFAULT 0,
  linked_skus jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quarantine_certifications_user_receipt_uniq
  ON quarantine_certifications (user_id, receipt_no);

CREATE INDEX IF NOT EXISTS quarantine_certifications_user_expires_idx
  ON quarantine_certifications (user_id, effective_expires_at);

CREATE INDEX IF NOT EXISTS quarantine_certifications_user_mfr_idx
  ON quarantine_certifications (user_id, manufacturer_code);

CREATE INDEX IF NOT EXISTS quarantine_certifications_user_random_idx
  ON quarantine_certifications (user_id, is_extended_by_random);

-- 3. SKU clearance & part-certification mappings
-- Deliberately unique on (user_id, source_sheet, row_no) — NOT (user_id, sku) — so multi-part SKUs
-- (e.g. lid/body rows across sheets) are stored 100% losslessly without collisions.
CREATE TABLE IF NOT EXISTS quarantine_sku_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  source_sheet text NOT NULL DEFAULT '제품별 검역 정보',
  row_no integer NOT NULL,
  sku varchar(120) NOT NULL,
  product_name text NOT NULL DEFAULT '',
  option_spec text,
  quarantine_type text NOT NULL DEFAULT '식품검역(기구·용기)',
  raw_target_flag text,
  materials text,
  colors text,
  manufacturer_code varchar(60),
  manufacturer_name_en text,
  manufacturer_expires_at date,
  manufacturer_status text,
  cert_receipt_nos jsonb NOT NULL DEFAULT '[]'::jsonb,
  part_certifications jsonb NOT NULL DEFAULT '[]'::jsonb,
  earliest_cert_expires_at date,
  has_random_extension boolean NOT NULL DEFAULT false,
  legacy_100kg_text text,
  legacy_expiry_text text,
  customs_photo_and_special_notes text,
  is_discontinued boolean NOT NULL DEFAULT false,
  overall_clearance_status text NOT NULL DEFAULT '실적번호미기재(확인필요)',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quarantine_sku_mappings_user_sheet_row_uniq
  ON quarantine_sku_mappings (user_id, source_sheet, row_no);

CREATE INDEX IF NOT EXISTS quarantine_sku_mappings_user_sku_idx
  ON quarantine_sku_mappings (user_id, sku);

CREATE INDEX IF NOT EXISTS quarantine_sku_mappings_user_status_idx
  ON quarantine_sku_mappings (user_id, overall_clearance_status);

CREATE INDEX IF NOT EXISTS quarantine_sku_mappings_user_mfr_idx
  ON quarantine_sku_mappings (user_id, manufacturer_code);

-- 4. Prohibited / discontinued quarantine items preservation list (입고금지·단종 보존 목록)
CREATE TABLE IF NOT EXISTS quarantine_prohibited_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  line_no integer NOT NULL,
  sku varchar(120) NOT NULL,
  product_name text NOT NULL DEFAULT '',
  option_spec text,
  quarantine_flag text,
  ban_reason text,
  materials text,
  decision text,
  status_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quarantine_prohibited_items_user_line_uniq
  ON quarantine_prohibited_items (user_id, line_no);

CREATE INDEX IF NOT EXISTS quarantine_prohibited_items_user_sku_idx
  ON quarantine_prohibited_items (user_id, sku);

-- 5. UNI-PASS non-MFDS requirement approvals (식물검역 · KC · 전파 요건승인 이력)
CREATE TABLE IF NOT EXISTS quarantine_unipass_non_mfds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  req_rqst_dt date,
  prcs_dttm text,
  org_cd varchar(40),
  org_nm text,
  form_nm text,
  req_rqst_no varchar(120) NOT NULL DEFAULT '',
  acap_no varchar(120) NOT NULL DEFAULT '',
  apre_no varchar(120) NOT NULL DEFAULT '',
  hsk varchar(40),
  prnm text,
  bl_no varchar(160),
  status text,
  factory text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quarantine_unipass_non_mfds_user_key_uniq
  ON quarantine_unipass_non_mfds (user_id, req_rqst_no, acap_no, apre_no);

CREATE INDEX IF NOT EXISTS quarantine_unipass_non_mfds_user_dt_idx
  ON quarantine_unipass_non_mfds (user_id, req_rqst_dt DESC);

CREATE INDEX IF NOT EXISTS quarantine_unipass_non_mfds_user_org_idx
  ON quarantine_unipass_non_mfds (user_id, org_nm);

-- RLS and least-privilege hardening (matching 0072/0075/0076/0077/0079/0080/0081)
ALTER TABLE quarantine_manufacturers ENABLE ROW LEVEL SECURITY;
ALTER TABLE quarantine_certifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE quarantine_sku_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE quarantine_prohibited_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE quarantine_unipass_non_mfds ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE quarantine_manufacturers FROM PUBLIC;
REVOKE ALL ON TABLE quarantine_certifications FROM PUBLIC;
REVOKE ALL ON TABLE quarantine_sku_mappings FROM PUBLIC;
REVOKE ALL ON TABLE quarantine_prohibited_items FROM PUBLIC;
REVOKE ALL ON TABLE quarantine_unipass_non_mfds FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE quarantine_manufacturers FROM anon;
    REVOKE ALL ON TABLE quarantine_certifications FROM anon;
    REVOKE ALL ON TABLE quarantine_sku_mappings FROM anon;
    REVOKE ALL ON TABLE quarantine_prohibited_items FROM anon;
    REVOKE ALL ON TABLE quarantine_unipass_non_mfds FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE quarantine_manufacturers FROM authenticated;
    REVOKE ALL ON TABLE quarantine_certifications FROM authenticated;
    REVOKE ALL ON TABLE quarantine_sku_mappings FROM authenticated;
    REVOKE ALL ON TABLE quarantine_prohibited_items FROM authenticated;
    REVOKE ALL ON TABLE quarantine_unipass_non_mfds FROM authenticated;
  END IF;
END $$;
