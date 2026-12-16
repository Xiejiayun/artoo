CREATE TABLE skill_rollouts (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  requested_by text NOT NULL REFERENCES users(id),
  source text NOT NULL,
  skill_id text NOT NULL,
  revision text NOT NULL,
  sha256 text NOT NULL,
  runtime text NOT NULL,
  bundle jsonb,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT skill_rollouts_runtime_chk CHECK (runtime IN ('codex', 'claude-code')),
  CONSTRAINT skill_rollouts_bundle_chk CHECK ((bundle IS NULL OR (bundle -> 'version' = '1'::jsonb) IS TRUE) AND expires_at > created_at)
);
--> statement-breakpoint
CREATE INDEX skill_rollouts_org_idx ON skill_rollouts (organization_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE skill_rollout_targets (
  rollout_id text NOT NULL REFERENCES skill_rollouts(id),
  computer_id text NOT NULL REFERENCES computers(id),
  device_id text NOT NULL REFERENCES devices(id),
  status text NOT NULL,
  request_id text,
  attempts integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (rollout_id, computer_id),
  CONSTRAINT skill_rollout_targets_status_chk CHECK (status IN ('queued','installing','installed','unchanged','conflict','not_enabled','runtime_unavailable','invalid_bundle','write_failed','cancelled','not_authorized','unconfirmed'))
);
--> statement-breakpoint
CREATE INDEX skill_rollout_targets_pending_idx ON skill_rollout_targets (computer_id, status, updated_at);
