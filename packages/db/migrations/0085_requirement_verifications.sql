CREATE TABLE requirement_verifications (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  requirement_id text NOT NULL REFERENCES project_requirements(id),
  version_ref_json jsonb NOT NULL,
  manifest_digest text NOT NULL,
  profile_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'passed', 'failed')),
  passed_count integer NOT NULL CHECK (passed_count >= 0),
  total_count integer NOT NULL CHECK (total_count >= 0 AND passed_count <= total_count),
  repair_attempt integer NOT NULL DEFAULT 0 CHECK (repair_attempt >= 0),
  failing_log_excerpt text,
  recorded_by_computer_id text REFERENCES computers(id),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX requirement_verifications_req_idx ON requirement_verifications (organization_id, requirement_id, created_at DESC, id DESC);
