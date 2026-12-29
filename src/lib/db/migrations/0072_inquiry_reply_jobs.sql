-- Inquiry 3-stage reply workflow tables & recollection-safe history.
-- Preserves existing `inquiries` 13-column definition untouched.

CREATE INDEX IF NOT EXISTS inquiries_user_market_requested_idx
  ON inquiries (user_id, marketplace_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS inquiry_reply_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id uuid NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  marketplace_id varchar(50) NOT NULL,
  state varchar(30) NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'drafted', 'approved', 'processing', 'completed', 'failed', 'held')),
  draft_text text NOT NULL DEFAULT '',
  draft_version integer NOT NULL DEFAULT 0 CHECK (draft_version >= 0),
  author_type varchar(20) NOT NULL DEFAULT 'manual'
    CHECK (author_type IN ('manual', 'bot', 'external')),
  author_id uuid,
  bot_draft_by varchar(120),
  needs_human_review boolean NOT NULL DEFAULT false,
  review_reason text,
  draft_updated_at timestamptz,
  approved_text text,
  approved_version integer CHECK (approved_version IS NULL OR approved_version >= 0),
  approved_revision varchar(64),
  approved_by uuid,
  approved_at timestamptz,
  hold_reason text,
  completion_source varchar(30)
    CHECK (completion_source IS NULL OR completion_source IN ('external', 'bot')),
  claim_id varchar(64),
  last_claim_id varchar(64),
  worker_id varchar(120),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code varchar(80),
  last_error_summary text,
  marketplace_receipt_id varchar(255),
  external_answered_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE inquiry_reply_jobs
  ADD COLUMN IF NOT EXISTS bot_draft_by varchar(120),
  ADD COLUMN IF NOT EXISTS needs_human_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS review_reason text,
  ADD COLUMN IF NOT EXISTS last_claim_id varchar(64),
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS external_answered_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS inquiry_reply_jobs_inquiry_id_uniq
  ON inquiry_reply_jobs (inquiry_id);

CREATE INDEX IF NOT EXISTS inquiry_reply_jobs_workspace_state_market_idx
  ON inquiry_reply_jobs (workspace_id, state, marketplace_id);

CREATE INDEX IF NOT EXISTS inquiry_reply_jobs_workspace_updated_idx
  ON inquiry_reply_jobs (workspace_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS inquiry_reply_jobs_dispatch_queue_idx
  ON inquiry_reply_jobs (workspace_id, marketplace_id, state, approved_at ASC)
  WHERE state IN ('approved', 'processing');

CREATE TABLE IF NOT EXISTS inquiry_reply_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES inquiry_reply_jobs(id) ON DELETE CASCADE,
  inquiry_id uuid NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  event_type varchar(40) NOT NULL,
  from_state varchar(30)
    CHECK (from_state IS NULL OR from_state IN ('pending', 'drafted', 'approved', 'processing', 'completed', 'failed', 'held')),
  to_state varchar(30) NOT NULL
    CHECK (to_state IN ('pending', 'drafted', 'approved', 'processing', 'completed', 'failed', 'held')),
  actor_type varchar(20) NOT NULL
    CHECK (actor_type IN ('staff', 'bot', 'collector', 'system')),
  actor_id uuid,
  draft_version integer NOT NULL CHECK (draft_version >= 0),
  snapshot_revision varchar(64),
  approved_body_snapshot text,
  note text,
  error_code varchar(80),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inquiry_reply_events_inquiry_created_idx
  ON inquiry_reply_events (inquiry_id, created_at DESC);

CREATE INDEX IF NOT EXISTS inquiry_reply_events_job_created_idx
  ON inquiry_reply_events (job_id, created_at DESC);

CREATE INDEX IF NOT EXISTS inquiry_reply_events_workspace_created_idx
  ON inquiry_reply_events (workspace_id, created_at DESC);

ALTER TABLE inquiry_reply_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE inquiry_reply_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  REVOKE ALL ON TABLE inquiry_reply_jobs FROM PUBLIC;
  REVOKE ALL ON TABLE inquiry_reply_events FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE inquiry_reply_jobs FROM anon;
    REVOKE ALL ON TABLE inquiry_reply_events FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE inquiry_reply_jobs FROM authenticated;
    REVOKE ALL ON TABLE inquiry_reply_events FROM authenticated;
  END IF;
END $$;
