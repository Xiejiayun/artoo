CREATE TABLE project_workspace_sources (
  project_id text PRIMARY KEY REFERENCES projects(id),
  organization_id text NOT NULL REFERENCES organizations(id),
  source_kind text NOT NULL CHECK (source_kind IN ('git_remote', 'local_folder', 'vcs_plugin')),
  workspace_source_json jsonb NOT NULL,
  updated_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX project_workspace_sources_org_idx ON project_workspace_sources (organization_id, source_kind);
--> statement-breakpoint
CREATE TABLE version_handoffs (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  task_id text REFERENCES tasks(id),
  requirement_id text REFERENCES project_requirements(id),
  run_id text,
  computer_id text REFERENCES computers(id),
  base_version_json jsonb NOT NULL,
  sealed_version_json jsonb NOT NULL,
  manifest_digest text NOT NULL,
  files_count integer NOT NULL CHECK (files_count >= 0),
  total_bytes bigint NOT NULL CHECK (total_bytes >= 0),
  closure_confirmed boolean NOT NULL CHECK (closure_confirmed = true),
  sealed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX version_handoffs_project_idx ON version_handoffs (organization_id, project_id, created_at DESC, id DESC);
