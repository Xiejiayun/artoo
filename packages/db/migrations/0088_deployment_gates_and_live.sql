CREATE TABLE deployment_gates (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  delivery_batch_id text NOT NULL REFERENCES delivery_batches(id),
  deploy_trigger text NOT NULL CHECK (deploy_trigger IN ('deploy_on_merge', 'post_merge_manual')),
  authorization_version integer NOT NULL CHECK (authorization_version >= 0),
  decision_id text NOT NULL REFERENCES project_decisions(id),
  base_branch_sha text NOT NULL,
  candidate_sha text NOT NULL,
  artifact_digest text NOT NULL,
  target_environment text NOT NULL,
  status text NOT NULL CHECK (status IN ('approved', 'consumed', 'invalidated')),
  invalidation_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX deployment_gates_delivery_idx ON deployment_gates (organization_id, delivery_batch_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE live_deployments (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  delivery_batch_id text NOT NULL REFERENCES delivery_batches(id),
  gate_id text NOT NULL REFERENCES deployment_gates(id),
  trigger_source text NOT NULL CHECK (trigger_source IN ('merge_pipeline', 'explicit_trigger', 'rollback')),
  idempotency_key text NOT NULL,
  deploy_count integer NOT NULL DEFAULT 1 CHECK (deploy_count = 1),
  target_environment text NOT NULL,
  deployed_commit_sha text NOT NULL,
  expected_artifact_digest text NOT NULL,
  expected_release_id text NOT NULL,
  pipeline_run_id text,
  status text NOT NULL CHECK (status IN ('triggered', 'healthy_verified', 'version_mismatch', 'version_unproven', 'failed', 'rolled_back')),
  external_probe_json jsonb,
  business_acceptance_json jsonb,
  previous_healthy_deployment_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT live_deployments_idempotency_uniq UNIQUE (organization_id, project_id, idempotency_key)
);
--> statement-breakpoint
CREATE INDEX live_deployments_project_idx ON live_deployments (organization_id, project_id, created_at DESC, id DESC);
