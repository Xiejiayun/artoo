CREATE TABLE delivery_batches (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  executor_kind text NOT NULL CHECK (executor_kind IN ('git_pr', 'github_release', 'live_deploy')),
  state text NOT NULL CHECK (state IN ('queued', 'pr_open', 'merged', 'released', 'withdrawn', 'failed')),
  idempotency_key text NOT NULL,
  head_branch text NOT NULL,
  base_branch text NOT NULL DEFAULT 'main',
  candidate_sha text NOT NULL,
  candidate_manifest_digest text NOT NULL,
  executor_computer_id text NOT NULL REFERENCES computers(id),
  pr_number integer,
  pr_url text,
  ci_summary_json jsonb,
  merge_commit_sha text,
  release_tag text,
  release_url text,
  checksums_sha256 text,
  created_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT delivery_batches_idempotency_uniq UNIQUE (organization_id, project_id, idempotency_key)
);
--> statement-breakpoint
CREATE INDEX delivery_batches_project_idx ON delivery_batches (organization_id, project_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE delivery_batch_requirements (
  delivery_batch_id text NOT NULL REFERENCES delivery_batches(id),
  requirement_id text NOT NULL REFERENCES project_requirements(id),
  PRIMARY KEY (delivery_batch_id, requirement_id)
);
